// Scanner HTTP surface (roomplan-api.openapi.yaml). Mounted only with local
// accounts: every caller is an account session.
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
  idSchema,
  scanAssetRequestSchema,
  scanIntentRequestSchema,
  scanNativeIngestRequestSchema,
  scanPublishRequestSchema,
} from "@scan-design/shared";
import type { ScanService } from "../scan/service.js";
import { parse } from "./errors.js";

export interface ScannerServices {
  scans: ScanService;
}

// Swift's UUID.uuidString is uppercase; the contract requires it lowercased.
const scanIdSchema = z
  .uuid()
  .refine((value) => value === value.toLowerCase(), "Use a lowercase UUID.");

export function scannerRoutes(
  { scans }: ScannerServices,
  limitUploads: (res: Response) => void,
) {
  const router = Router();
  const account = (res: Response) => res.locals.accountId as string;
  const projectId = (req: Request) => parse(idSchema, req.params.id);
  const scanId = (req: Request) => parse(scanIdSchema, req.params.scanId);
  router.param("id", (req, res, next) => {
    res.locals.route = req.route.path;
    res.locals.projectId = projectId(req);
    if (req.params.scanId) res.locals.scanId = scanId(req);
    next();
  });
  router.get("/projects/:id/scan-readiness", async (req, res) => {
    res.json(await scans.readiness(projectId(req)));
  });
  router.post("/projects/:id/scans/ingest", async (req, res) => {
    limitUploads(res);
    res
      .status(202)
      .json(
        await scans.ingest(
          projectId(req),
          account(res),
          req.get("Idempotency-Key"),
          req.body,
        ),
      );
  });
  // Registered before the :scanId route, which would otherwise claim "latest".
  router.get("/projects/:id/scans/latest", async (req, res) => {
    res.json({ scan: await scans.latestUnreviewed(projectId(req)) });
  });
  router.get("/projects/:id/scans/:scanId", async (req, res) => {
    res.json(await scans.status(projectId(req), scanId(req)));
  });
  router.post("/projects/:id/scans/:scanId/intent", async (req, res) => {
    res.json(
      await scans.intent(
        projectId(req),
        account(res),
        scanId(req),
        parse(scanIntentRequestSchema, req.body),
      ),
    );
  });
  router.post(
    "/projects/:id/scans/:scanId/assets/presign",
    async (req, res) => {
      limitUploads(res);
      res
        .status(201)
        .json(
          await scans.presign(
            projectId(req),
            scanId(req),
            parse(scanAssetRequestSchema, req.body),
          ),
        );
    },
  );
  router.post(
    "/projects/:id/scans/:scanId/assets/:assetId/complete",
    async (req, res) => {
      limitUploads(res);
      res.json(
        await scans.complete(
          projectId(req),
          scanId(req),
          parse(idSchema, req.params.assetId),
        ),
      );
    },
  );
  router.post("/projects/:id/scans/:scanId/ingest-native", async (req, res) => {
    limitUploads(res);
    const { assetId, autoPublish } = parse(
      scanNativeIngestRequestSchema,
      req.body,
    );
    res
      .status(202)
      .json(
        await scans.ingestCapturedRoom(
          projectId(req),
          account(res),
          scanId(req),
          assetId,
          autoPublish,
        ),
      );
  });
  router.post("/projects/:id/scans/:scanId/publish", async (req, res) => {
    res.json(
      await scans.publish(
        projectId(req),
        account(res),
        scanId(req),
        parse(scanPublishRequestSchema, req.body),
      ),
    );
  });
  router.post("/projects/:id/scans/:scanId/cancel", async (req, res) => {
    parse(z.strictObject({}), req.body ?? {});
    res.json(await scans.cancel(projectId(req), account(res), scanId(req)));
  });
  return router;
}
