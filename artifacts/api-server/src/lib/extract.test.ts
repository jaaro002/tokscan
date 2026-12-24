import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import {
  detectPlatform, extractLink, isWall, normalizeUrl, parseBluesky, parseFxTweet, parseInstagramEmbed, parseReddit,
} from "./extract";
import { withFallback } from "./ai";
import { parsePage } from "./html";
import { parseJson3, photosIn, pickCaptionTrack, pickStreams, reserveMinutes } from "./media";
import { grabJpeg, isImage } from "./visuals";
import { linksIn } from "../routes/ocr";
import { isPublicAddress, safeFetch } from "./safe-fetch";

test("detects platforms by real hostname", () => {
  assert.equal(detectPlatform("https://vm.tiktok.com/abc"), "TikTok");
  assert.equal(detectPlatform("https://youtu.be/abc"), "YouTube");
  assert.equal(detectPlatform("https://mobile.twitter.com/a/status/1"), "X");
  assert.equal(detectPlatform("https://tiktok.com.evil.example/x"), null);
  assert.equal(detectPlatform("https://evil.example/?u=tiktok.com"), null);
  assert.equal(detectPlatform("https://netflix.com/x"), null); // ends in "x.com"
});

test("normalizes pasted links", () => {
  assert.equal(normalizeUrl("look at this https://x.com/a/status/1 lol"), "https://x.com/a/status/1");
  assert.equal(normalizeUrl("instagram.com/p/abc"), "https://instagram.com/p/abc");
  assert.equal(normalizeUrl("hello there"), null);
  assert.equal(normalizeUrl("file:///etc/passwd"), null);
  assert.equal(normalizeUrl("https://user:pass@example.com/"), null);
});

test("knows which addresses are public", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::"]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(ip), true, ip);
});

let server: http.Server;
let base = "";
before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/big") return void res.end("x".repeat(5000));
    if (req.url === "/hop") return void res.writeHead(302, { location: "/big" }).end();
    if (req.url === "/loop") return void res.writeHead(302, { location: "/loop" }).end();
    res.end("secret");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test("refuses private hosts by IP, disguised IP and name", async () => {
  const port = new URL(base).port;
  for (const host of ["127.0.0.1", "localhost", "2130706433", "0x7f.1", "[::1]", "[::ffff:127.0.0.1]"]) {
    await assert.rejects(safeFetch(`http://${host}:${port}/`), /not a public address/, host);
  }
  const result = await extractLink(`${base}/`);
  assert.equal(result.ok, false);
});

test("limits size and redirects", async () => {
  process.env.TOKSCAN_TEST_ALLOW_PRIVATE_HOSTS = "1";
  try {
    await assert.rejects(safeFetch(`${base}/big`, { maxBytes: 100 }), /too large/);
    const cut = await safeFetch(`${base}/hop`, { maxBytes: 100, truncate: true });
    assert.equal(cut.body.length, 100);
    assert.equal(cut.url, `${base}/big`);
    await assert.rejects(safeFetch(`${base}/loop`), /redirects/);
  } finally { delete process.env.TOKSCAN_TEST_ALLOW_PRIVATE_HOSTS; }
});

test("reads page details, apostrophes and entities included", () => {
  const page = parsePage(
    `<title>x</title><meta property="og:title" content="Jackson's post &amp; more"><meta content='/a.jpg' property='og:image'>
     <script type="application/ld+json">{"@type":"SocialMediaPosting","articleBody":"Full post","author":{"name":"Ann"}}</script>`,
    "https://site.example/p/1",
  );
  assert.equal(page.title, "Jackson's post & more");
  assert.deepEqual(page.images, ["https://site.example/a.jpg"]);
  assert.equal(page.body, "Full post");
  assert.equal(page.author, "Ann");
});

test("spots login walls without rejecting real posts", () => {
  for (const t of ["Instagram", "Login • Instagram", "Log in to Facebook", "Just a moment...", "Sign Up | LinkedIn"]) assert.equal(isWall(t), true, t);
  for (const t of ["Ann on Instagram: \"hello\"", "How to join tables in SQL", "Sign up sheet ideas for a bake sale"]) assert.equal(isWall(t), false, t);
});

test("reads an X post with a quote, photo and video", () => {
  const f = parseFxTweet({
    text: "hi", author: { screen_name: "a" }, quote: { text: "orig", author: { screen_name: "b" } },
    media: { photos: [{ url: "https://p/1.jpg", altText: "cat" }], videos: [{ url: "https://v/1.mp4", duration: 9, type: "video" }] },
  });
  assert.equal(f.text, "hi\n\nQuoting @b: orig");
  assert.deepEqual(f.images, [{ url: "https://p/1.jpg", alt: "cat" }]);
  assert.equal(f.audio?.duration, 9);
});

test("reads a Bluesky post with images and a quote", () => {
  const f = parseBluesky({
    author: { handle: "a.bsky.social" }, record: { text: "hi" },
    embed: { media: { images: [{ fullsize: "https://i/1.jpg", alt: "dog" }] }, record: { record: { author: { handle: "b" }, value: { text: "orig" } } } },
  });
  assert.equal(f.text, "hi\n\nQuoting @b: orig");
  assert.deepEqual(f.images, [{ url: "https://i/1.jpg", alt: "dog" }]);
});

test("reads a Reddit gallery and its top comments", () => {
  const f = parseReddit([
    { data: { children: [{ data: {
      title: "T", author: "u", subreddit: "s", selftext: "body", is_self: true,
      gallery_data: { items: [{ media_id: "m" }] }, media_metadata: { m: { s: { u: "https://i/1.jpg?a=1&amp;b=2" } } },
    } }] } },
    { data: { children: [{ kind: "t1", data: { author: "c", score: 3, body: "nice" } }] } },
  ]);
  assert.equal(f?.images?.[0]?.url, "https://i/1.jpg?a=1&b=2");
  assert.match(f?.text ?? "", /body\n\nTop comments:\n- u\/c \(3\): nice/);
  assert.equal(parseReddit({ error: 403 }), null);
});

test("reads an Instagram carousel from the embed page", () => {
  const ctx = JSON.stringify({ gql_data: { shortcode_media: {
    owner: { username: "ann" }, edge_media_to_caption: { edges: [{ node: { text: "cap \"q\"" } }] }, display_url: "https://i/0.jpg",
    edge_sidecar_to_children: { edges: [{ node: { display_url: "https://i/1.jpg" } }, { node: { display_url: "https://i/2.jpg" } }] },
  } } });
  const f = parseInstagramEmbed(`<script>x({"contextJSON":${JSON.stringify(ctx)}})</script>`);
  assert.equal(f?.author, "@ann");
  assert.equal(f?.text, 'cap "q"');
  assert.equal(f?.images?.length, 2);

  const plain = parseInstagramEmbed(
    `<img class="EmbeddedMediaImage" src="https://i/1.jpg?a&amp;b"><div class="Caption"><a class="CaptionUsername" href="#">ann</a><br>hello<div class="CaptionComments">`,
  );
  assert.equal(plain?.text, "hello");
  assert.equal(plain?.images?.[0]?.url, "https://i/1.jpg?a&b");
  assert.equal(parseInstagramEmbed("<html>Log in</html>"), null);
});

test("picks spoken-language captions over machine translations", () => {
  const orig = [{ url: "o" }];
  assert.equal(pickCaptionTrack({ automatic_captions: { af: [], en: [], "es-orig": orig } }), orig);
  const human = [{ url: "h" }];
  assert.equal(pickCaptionTrack({ subtitles: { live_chat: [], en: human }, automatic_captions: { "en-orig": orig } }), human);
  assert.equal(pickCaptionTrack({ subtitles: { live_chat: [] } }), null);
  assert.equal(parseJson3('{"events":[{"segs":[{"utf8":"hello"},{"utf8":" there"}]},{"segs":[{"utf8":"\\n"}]},{}]}'), "hello there");
});

test("picks a readable video stream and a small audio stream", () => {
  const f = (o: object) => ({ protocol: "https", url: "https://v/x", ...o });
  const { video, audio } = pickStreams({ duration: 5, formats: [
    f({ url: "https://v/sb", protocol: "mhtml", vcodec: "none", acodec: "none" }),
    f({ url: "https://v/a", vcodec: "none", acodec: "mp4a", tbr: 50 }),
    f({ url: "https://v/360", vcodec: "avc1", acodec: "none", height: 360 }),
    f({ url: "https://v/720", vcodec: "avc1", acodec: "none", height: 720 }),
    f({ url: "https://v/1080", vcodec: "avc1", acodec: "none", height: 1080 }),
  ] });
  assert.equal(video?.url, "https://v/720");
  assert.equal(audio?.url, "https://v/a");
});

test("stops speech-to-text at the daily allowance", () => {
  assert.equal(reserveMinutes(6, 10), true);
  assert.equal(reserveMinutes(6, 10), false);
  assert.equal(reserveMinutes(4, 10), true);
});

test("opens only real images, not playlists dressed up as one", async () => {
  const playlist = Buffer.from("#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1/secret.ts\n");
  assert.equal(isImage(playlist), false);
  assert.equal(await grabJpeg(playlist, {}), null);
  assert.equal(isImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), false);
  assert.equal(isImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), true);
});

test("finds shared links once, without trailing punctuation or the post itself", () => {
  assert.deepEqual(linksIn("See https://a.example/x. Also (https://b.example/y) and https://a.example/x, https://me.example/", "https://me.example/"), ["https://a.example/x", "https://b.example/y"]);
  assert.deepEqual(linksIn(null, null), []);
});

test("moves to the second AI model when the first is busy, then tries it again later", async () => {
  const used: string[] = [];
  let status: number | undefined = 429;
  const send = async (model: string) => {
    used.push(model);
    if (model === "a" && status !== 200) throw Object.assign(new Error("no"), { status });
    return {} as never;
  };
  await withFallback(["a", "b"], send, 1_000);
  await withFallback(["a", "b"], send, 2_000);
  assert.deepEqual(used, ["a", "b", "b"]);
  status = 200;
  await withFallback(["a", "b"], send, 1_000_000);
  assert.equal(used.at(-1), "a");
  status = 401; // a bad key fails everywhere, so don't hide it
  await assert.rejects(withFallback(["a", "b"], send, 2_000_000));
});

test("collects photos from a mixed Instagram carousel, but not video covers", () => {
  assert.deepEqual(photosIn({ entries: [{ thumbnail: "p1", formats: [] }, { thumbnail: "cover", formats: [{}] }, null, { thumbnail: "p2" }] }), ["p1", "p2"]);
  assert.deepEqual(photosIn({ thumbnail: "cover", formats: [{}] }), []);
});
