import { Router, type IRouter } from "express";
import healthRouter from "./health";
import scrapeRouter from "./scrape";
import ocrRouter from "./ocr";

const router: IRouter = Router();

router.use(healthRouter);
router.use(scrapeRouter);
router.use(ocrRouter);

export default router;
