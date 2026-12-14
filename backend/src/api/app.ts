import { randomUUID } from "node:crypto";
import express from "express";
import type { Request, Response, ErrorRequestHandler } from "express";
import { z } from "zod";
import {
  API_BASE_PATH,
  CAD_MM_PER_UNIT,
  apiRoutes,
  idSchema,
  inferSourceKind,
  parseFloorplanDocument,
  uploadMimeTypeSchema,
} from "@scan-design/shared";
import type {
  ApiRouteName,
  FloorplanDocument,
  SourceScope,
  SourceRecord,
} from "@scan-design/shared";
import type { JobRecord } from "../repositories/database.js";
import type { ScanRepository } from "../repositories/scan-repository.js";
import { parseCadDraftForSave } from "../repositories/cad-publication.js";
import type { ProjectEvents } from "../queues/events.js";
import { uploadKey, verifyUpload } from "../storage/upload.js";
import type { UploadStorage } from "../storage/upload.js";
import type { DeriveFloorplan } from "./derive.js";
import { ApiError, conflict, parse } from "./errors.js";

interface ApiDependencies {
  repository: ScanRepository;
  storage: UploadStorage;
  dispatch: (record: JobRecord) => Promise<void>;
  events: ProjectEvents;
  deriveFloorplan: DeriveFloorplan;
  origins: readonly string[];
  maxUploadBytes: number;
  objectPrefix: string;
  presignTtl: number;
  cadV2?: boolean;
  cadV3?: boolean;
  uploadRateLimit: number;
  readiness?: () => Promise<boolean>;
  shutdown?: AbortSignal;
  log?: (entry: Record<string, unknown>) => void;
}

function queryNumbers(query: Request["query"]) {
  return Object.fromEntries(
    Object.entries(query).map(([key, value]) => [
      key,
      typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value,
    ]),
  );
}

export function createApp(deps: ApiDependencies) {
  const { repository, storage, events } = deps;
  const app = express();
  const router = express.Router();
  app.disable("x-powered-by");
  const log = deps.log ?? ((entry) => console.log(JSON.stringify(entry)));
  let uploadWindowStart = 0;
  let uploadCount = 0;
  let activeVerifications = 0;

  app.use((req, res, next) => {
    const requestId = randomUUID();
    const start = Date.now();
    res.setHeader("X-Request-Id", requestId);
    res.on("finish", () =>
      log({
        event: "http.request",
        requestId,
        method: req.method,
        route: res.locals.route,
        projectId: res.locals.projectId,
        jobId: res.locals.jobId,
        status: res.statusCode,
        elapsedMs: Date.now() - start,
      }),
    );
    if (!["127.0.0.1", "localhost", "[::1]"].includes(req.hostname)) {
      next(
        new ApiError(
          403,
          "INVALID_REQUEST",
          "Connect to this API through localhost.",
        ),
      );
      return;
    }
    if (deps.shutdown?.aborted) {
      res.setHeader("Connection", "close");
      res.sendStatus(503);
      return;
    }
    const origin = req.get("Origin");
    res.vary("Origin");
    if (origin) {
      if (!deps.origins.includes(origin)) {
        next(
          new ApiError(
            403,
            "INVALID_REQUEST",
            "This browser origin is not allowed.",
          ),
        );
        return;
      }
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader(
        "Access-Control-Allow-Methods",
        "GET, POST, PATCH, OPTIONS",
      );
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader(
        "Access-Control-Expose-Headers",
        "X-Request-Id, Retry-After",
      );
    }
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });
  if (deps.readiness) {
    const ready = deps.readiness;
    app.get("/health/ready", async (_req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.sendStatus((await ready()) ? 200 : 503);
    });
  }
  app.use(express.json({ limit: "10mb" }));

  function enforceUploadRate(res: Response) {
    const time = Date.now();
    if (time - uploadWindowStart >= 60_000) {
      uploadWindowStart = time;
      uploadCount = 0;
    }
    uploadCount++;
    if (uploadCount <= deps.uploadRateLimit) return;
    res.setHeader(
      "Retry-After",
      Math.ceil((60_000 - (time - uploadWindowStart)) / 1000),
    );
    throw new ApiError(
      429,
      "RATE_LIMITED",
      "Too many upload requests. Retry shortly.",
    );
  }

  async function getProject(req: Request) {
    const project = await repository.getProject({
      projectId: parse(idSchema, req.params.id),
    });
    if (!project)
      throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found.");
    return project;
  }

  async function getSource(req: Request) {
    const project = await getProject(req);
    const scope = {
      projectId: project.id,
      sourceId: parse(idSchema, req.params.sourceId),
    };
    const source = await repository.getSource(scope);
    if (!source)
      throw new ApiError(404, "SOURCE_NOT_FOUND", "Source not found.");
    return { project, scope, source };
  }

  async function getJob(req: Request) {
    const project = await getProject(req);
    const jobId = parse(idSchema, req.params.jobId);
    const result = await repository.getJob({ projectId: project.id, jobId });
    if (!result) throw new ApiError(404, "JOB_NOT_FOUND", "Job not found.");
    return { project, jobId, result };
  }

  async function cleanupStaging(scope: SourceScope, source: SourceRecord) {
    try {
      await storage.deleteStagedObject(source.uploadKey);
    } catch {
      log({ event: "upload.staging_cleanup_failed", ...scope });
    }
  }

  async function accepted(res: Response, record: JobRecord) {
    res.locals.jobId = record.job.id;
    await deps.dispatch(record);
    res.status(202).json({ jobId: record.job.id });
  }

  function register(
    name: ApiRouteName,
    handler: (req: Request, res: Response) => Promise<unknown>,
  ) {
    const { method, path } = apiRoutes[name];
    const wrapped = async (req: Request, res: Response) => {
      res.locals.route = path;
      res.locals.projectId = req.params.id;
      return handler(req, res);
    };
    if (method === "GET") router.get(path, wrapped);
    else if (method === "POST") router.post(path, wrapped);
    else router.patch(path, wrapped);
  }

  register("createProject", async (req, res) =>
    res
      .status(201)
      .json(
        await repository.createProject(
          parse(apiRoutes.createProject.body, req.body),
        ),
      ),
  );
  register("listProjects", async (req, res) => {
    const { page, pageSize } = parse(
      apiRoutes.listProjects.query,
      queryNumbers(req.query),
    );
    return res.json(await repository.listProjects(page, pageSize));
  });
  register("getProject", async (req, res) =>
    res.json(await repository.getDetails(await getProject(req))),
  );
  register("patchProject", async (req, res) =>
    res.json(
      await repository.patchProject(
        (await getProject(req)).id,
        parse(apiRoutes.patchProject.body, req.body),
      ),
    ),
  );

  register("presignSource", async (req, res) => {
    enforceUploadRate(res);
    const project = await getProject(req);
    const body = parse(apiRoutes.presignSource.body, req.body);
    if (/\.dwg$/iu.test(body.fileName))
      throw new ApiError(
        415,
        "UNSUPPORTED_FORMAT",
        "DWG uploads are unavailable. Upload an ASCII DXF.",
      );
    const mimeType = uploadMimeTypeSchema.safeParse(body.mimeType);
    const kind = inferSourceKind(body.fileName, body.mimeType);
    if (!mimeType.success || !kind)
      throw new ApiError(
        415,
        "UNSUPPORTED_FORMAT",
        "Upload a PDF, PNG, JPEG, or ASCII DXF.",
      );
    if (body.sizeBytes > deps.maxUploadBytes)
      throw new ApiError(
        413,
        "FILE_TOO_LARGE",
        "The file exceeds the upload size limit.",
      );
    const summary = {
      id: randomUUID(),
      projectId: project.id,
      kind,
      originalName: body.fileName,
      mimeType: mimeType.data,
      sizeBytes: body.sizeBytes,
      createdAt: new Date().toISOString(),
    };
    const staging = uploadKey(deps.objectPrefix, summary);
    const expiresAt = new Date(
      Date.now() + deps.presignTtl * 1000,
    ).toISOString();
    const url = await storage.signUpload(
      staging,
      summary.mimeType,
      deps.presignTtl,
    );
    await repository.reserveSource({ summary, uploadKey: staging, expiresAt });
    return res.status(201).json({
      sourceId: summary.id,
      uploadUrl: url,
      headers: { "Content-Type": summary.mimeType },
      expiresAt,
    });
  });

  register("completeSource", async (req, res) => {
    enforceUploadRate(res);
    const { scope, source } = await getSource(req);
    const previous = await repository.existingUploadJob(scope);
    if (previous) {
      await cleanupStaging(scope, source);
      return accepted(res, previous);
    }
    if (source.verified || Date.parse(source.expiresAt) <= Date.now()) {
      await cleanupStaging(scope, source);
      throw new ApiError(
        409,
        "UPLOAD_FAILED",
        "This upload reservation is no longer active.",
      );
    }
    if (activeVerifications >= 4) {
      res.setHeader("Retry-After", "1");
      throw new ApiError(
        429,
        "RATE_LIMITED",
        "Upload verification is busy. Retry shortly.",
      );
    }
    activeVerifications++;
    try {
      const verified = await verifyUpload(
        storage,
        source,
        deps.objectPrefix,
        deps.maxUploadBytes,
        deps.cadV2 || deps.cadV3,
      );
      const job = await repository.completeSource(
        scope,
        verified,
        deps.cadV3 ? "v3" : undefined,
      );
      await cleanupStaging(scope, source);
      return accepted(res, job);
    } catch (error) {
      if (
        error instanceof ApiError &&
        [
          "FILE_TOO_LARGE",
          "UPLOAD_SIZE_MISMATCH",
          "UNSUPPORTED_FORMAT",
          "DXF_BINARY_NOT_SUPPORTED",
          "SOURCE_ALREADY_ACTIVE",
          "UPLOAD_FAILED",
        ].includes(error.body.code)
      )
        await cleanupStaging(scope, source);
      if (error instanceof ApiError && error.body.code === "UPLOAD_NOT_FOUND") {
        const existing = await repository.existingUploadJob(scope);
        if (existing) return accepted(res, existing);
      }
      throw error;
    } finally {
      activeVerifications--;
    }
  });

  register("getSource", async (req, res) => {
    const { source } = await getSource(req);
    const { verified, raster, dxfInfo, pdf, scale } = source;
    const expiresAt = new Date(
      Date.now() + deps.presignTtl * 1000,
    ).toISOString();
    const [download, underlay] = await Promise.all(
      [verified?.storageKey, raster?.rasterKey].map(async (key) =>
        key
          ? { url: await storage.signDownload(key, deps.presignTtl), expiresAt }
          : undefined,
      ),
    );
    return res.json({
      ...source.summary,
      raster,
      dxfInfo,
      pdf,
      scale,
      download,
      underlay,
    });
  });

  register("getLayerPreview", async (req, res) => {
    const { source } = await getSource(req);
    if (!source.layerPreview)
      throw new ApiError(
        409,
        "SOURCE_NOT_READY",
        "Layer preview is unavailable.",
      );
    return res.json(source.layerPreview);
  });

  register("getCadArtifact", async (req, res) => {
    const { source } = await getSource(req);
    res.setHeader("Cache-Control", "private, no-store");
    if (source.summary.kind !== "dxf")
      throw new ApiError(
        415,
        "UNSUPPORTED_FORMAT",
        "This source has no CAD drawing.",
      );
    if (!source.verified?.cadArtifact)
      throw new ApiError(
        409,
        "SOURCE_NOT_READY",
        "A verified CAD V2 artifact is unavailable.",
      );
    const { storageKey, cadArtifact } = source.verified;
    const expiresAt = new Date(
      Date.now() + deps.presignTtl * 1000,
    ).toISOString();
    return res.json(
      apiRoutes.getCadArtifact.responses[200].parse({
        schemaVersion: 1,
        sourceId: source.summary.id,
        artifact: cadArtifact,
        download: {
          url: await storage.signDownload(storageKey, deps.presignTtl),
          expiresAt,
        },
      }),
    );
  });

  register("extractCad", async (req, res) => {
    const { scope } = await getSource(req);
    const {
      editableDraft,
      engine,
      rejectVersionId,
      manualLayerReview,
      ...overrides
    } = parse(apiRoutes.extractCad.body, req.body);
    const useV3 = engine === "v3" || (engine === undefined && deps.cadV3);
    if (useV3 && !deps.cadV3)
      throw new ApiError(
        409,
        "SOURCE_NOT_READY",
        "CAD V3 is disabled on this instance.",
      );
    if (engine === "v2" && !deps.cadV2 && !deps.cadV3)
      throw new ApiError(
        409,
        "SOURCE_NOT_READY",
        "The CAD V2 runner is disabled.",
      );
    if (useV3 && editableDraft)
      throw new ApiError(
        400,
        "INVALID_REQUEST",
        "The editable draft override is for CAD V2.",
      );
    if (
      manualLayerReview ||
      (rejectVersionId && (!useV3 || Object.keys(overrides).length))
    )
      throw new ApiError(
        400,
        "INVALID_REQUEST",
        "Request layer review for the current assisted draft.",
      );
    return accepted(
      res,
      await repository.queueSourceJob(
        scope,
        {
          kind: "cad-process",
          overrides: rejectVersionId ? { manualLayerReview: true } : overrides,
          ...(useV3 ? { engine: "v3" as const } : {}),
          ...(editableDraft ? { editableDraft } : {}),
        },
        rejectVersionId,
      ),
    );
  });

  register("selectPdfPage", async (req, res) =>
    accepted(
      res,
      await repository.queueSourceJob((await getSource(req)).scope, {
        kind: "pdf-rasterize",
        ...parse(apiRoutes.selectPdfPage.body, req.body),
      }),
    ),
  );
  register("normalizeSource", async (req, res) =>
    accepted(
      res,
      await repository.queueSourceJob((await getSource(req)).scope, {
        kind: "dxf-normalize",
        normalize: parse(apiRoutes.normalizeSource.body, req.body),
      }),
    ),
  );
  register("startCadTrace", async (req, res) => {
    const { scope } = await getSource(req);
    const { unit, jobId } = parse(apiRoutes.startCadTrace.body, req.body);
    const result = await repository.startCadTrace(scope, jobId, {
      unit,
      mmPerDrawingUnit: CAD_MM_PER_UNIT[unit],
    });
    if (result.outcome === "stale")
      throw new ApiError(
        409,
        "SOURCE_NOT_READY",
        "Reload the current drawing before tracing.",
      );
    return res.status(201).json(result.value);
  });
  register("calibrateSource", async (req, res) => {
    const { scope, source } = await getSource(req);
    const { pointA, pointB, realDistanceMm } = parse(
      apiRoutes.calibrateSource.body,
      req.body,
    );
    const { raster } = source;
    if (!raster)
      throw new ApiError(
        409,
        "SOURCE_NOT_READY",
        "Inspect the raster before calibrating it.",
      );
    const inside = ({ x, y }: typeof pointA) =>
      x >= 0 && x <= raster.widthPx && y >= 0 && y <= raster.heightPx;
    if (!inside(pointA) || !inside(pointB))
      throw new ApiError(
        400,
        "INVALID_REQUEST",
        "Choose calibration points inside the raster.",
      );
    const distance = Math.hypot(pointB.x - pointA.x, pointB.y - pointA.y);
    const scale = {
      mmPerPx: realDistanceMm / distance,
      method: "user_two_point",
    } as const;
    if (!Number.isFinite(scale.mmPerPx) || scale.mmPerPx <= 0)
      throw new ApiError(
        400,
        "INVALID_REQUEST",
        "The calibration scale is outside the supported numeric range.",
      );
    const document: FloorplanDocument = {
      schemaVersion: 1,
      units: "mm",
      levels: [
        {
          id: "level_" + randomUUID(),
          name: "Ground Floor",
          index: 0,
          elevationMm: 0,
          ceilingHeightMm: null,
          nodes: [],
          walls: [],
          openings: [],
          rooms: [],
          structural: [],
          underlay: {
            assetKey: raster.rasterKey,
            scale: scale.mmPerPx,
            origin: { x: 0, y: 0 },
            rotationDeg: 0,
            opacity: 0.5,
          },
        },
      ],
    };
    const publication = await repository.calibrateFloorplan({
      ...scope,
      baseVersion: null,
      scale,
      rasterKey: raster.rasterKey,
      document,
      createdBy: "system",
    });
    if (publication.outcome === "stale")
      throw new ApiError(
        409,
        "SOURCE_NOT_READY",
        "The raster changed before calibration was saved.",
      );
    return res.status(201).json(publication.value);
  });
  register("resetSource", async (req, res) =>
    res.json(await repository.resetSource((await getProject(req)).id)),
  );

  register("getJob", async (req, res) => {
    const { result, jobId } = await getJob(req);
    res.locals.jobId = jobId;
    return res.json(result.job);
  });
  register("retryJob", async (req, res) => {
    const { project, jobId } = await getJob(req);
    const { failedAttempt } = parse(apiRoutes.retryJob.body, req.body);
    return accepted(
      res,
      await repository.retryJob(project.id, jobId, failedAttempt),
    );
  });

  register("getFloorplan", async (req, res) => {
    const plan = await repository.getCurrentFloorplan({
      projectId: (await getProject(req)).id,
    });
    if (!plan)
      throw new ApiError(
        404,
        "FLOORPLAN_NOT_FOUND",
        "This project has no current floorplan.",
      );
    return res.json(plan);
  });
  register("listFloorplanVersions", async (req, res) =>
    res.json({
      items: await repository.listVersions((await getProject(req)).id),
    }),
  );
  register("saveCadDraft", async (req, res) => {
    const { scope } = await getSource(req);
    const body = parse(
      apiRoutes.saveCadDraft.body.extend({ draft: z.unknown() }),
      req.body,
    );
    const draft = parseCadDraftForSave(body.draft);
    const result = await repository.saveCadDraft({
      ...scope,
      baseVersion: body.baseVersion,
      draft,
      ...(body.changeNote ? { changeNote: body.changeNote } : {}),
    });
    if (result.outcome === "stale")
      throw conflict(
        (await repository.getCurrentFloorplan({ projectId: scope.projectId }))
          ?.version ?? null,
      );
    return res.status(201).json(result.value);
  });
  register("getCadExtractionTrace", async (req, res) => {
    const { scope } = await getSource(req);
    const trace = await repository.getCadExtractionTrace({
      ...scope,
      floorplanVersionId: parse(idSchema, req.params.floorplanVersionId),
    });
    if (!trace)
      throw new ApiError(
        404,
        "FLOORPLAN_NOT_FOUND",
        "CAD extraction trace not found.",
      );
    res.set("Cache-Control", "private, no-store");
    return res.json(trace);
  });
  register("createFloorplanVersion", async (req, res) => {
    const project = await getProject(req);
    const body = parse(
      apiRoutes.createFloorplanVersion.body.extend({ document: z.unknown() }),
      req.body,
    );
    const current = await repository.getCurrentFloorplan({
      projectId: project.id,
    });
    if (current?.version !== body.baseVersion)
      throw conflict(current?.version ?? null);
    const parsed = parseFloorplanDocument(body.document);
    if (!parsed.success)
      throw new ApiError(
        422,
        parsed.error.code,
        "The floorplan failed integrity checks.",
        {
          issues: parsed.error.issues.map(({ path, message }) => ({
            path: path.map(String),
            message,
          })),
        },
      );
    if (current.cad) {
      const prior = current.document.levels[0];
      const level = parsed.data.levels[0];
      if (
        parsed.data.levels.length !== 1 ||
        !level ||
        !prior ||
        level.id !== prior.id ||
        level.index !== prior.index ||
        level.elevationMm !== prior.elevationMm
      )
        throw new ApiError(
          422,
          "INVALID_REQUEST",
          "CAD review edits must stay on the originally imported level.",
        );
    }
    const document = deps.deriveFloorplan(
      parsed.data,
      current.document,
      current.cad !== undefined,
    );
    const result = await repository.saveFloorplan({
      projectId: project.id,
      sourceId: current.sourceId,
      baseVersion: body.baseVersion,
      document,
      changeNote: body.changeNote,
      createdBy: "user",
      ...(body.confirmCadDimensions ? { confirmCadDimensions: true } : {}),
    });
    if (result.outcome === "stale")
      throw conflict(
        (await repository.getCurrentFloorplan({ projectId: project.id }))
          ?.version ?? null,
      );
    return res.status(201).json(result.value);
  });
  register("validateFloorplan", async (req, res) => {
    const { baseVersion, stage } = parse(
      apiRoutes.validateFloorplan.body,
      req.body,
    );
    const result = await repository.requestValidation(
      (await getProject(req)).id,
      baseVersion,
      stage,
    );
    return "job" in result ? accepted(res, result) : res.json(result);
  });
  register("transitionProject", async (req, res) =>
    res.json(
      await repository.transition(
        (await getProject(req)).id,
        parse(apiRoutes.transitionProject.body, req.body).to,
      ),
    ),
  );

  register("projectEvents", async (req, res) => {
    const project = await getProject(req);
    if (deps.shutdown?.aborted) {
      res.setHeader("Connection", "close");
      res.sendStatus(503);
      return;
    }
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    res.write(": connected\n\n");
    const send = (line: string) => {
      if (!res.write(line)) res.end();
    };
    const unsubscribe = events.subscribe(project.id, (event) =>
      send(
        "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n",
      ),
    );
    const heartbeat = setInterval(() => send(": heartbeat\n\n"), 15_000);
    const closeStream = () => res.end();
    deps.shutdown?.addEventListener("abort", closeStream, { once: true });
    res.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      deps.shutdown?.removeEventListener("abort", closeStream);
    });
  });

  app.use(API_BASE_PATH, router);
  app.use((_req, res) =>
    res.status(404).json({
      error: { code: "INVALID_REQUEST", message: "Route not found." },
    }),
  );
  const handleError: ErrorRequestHandler = (
    error: unknown,
    _req,
    res,
    next,
  ) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    if (error instanceof ApiError) {
      if (error.body.code === "CAD_V3_INVALID_DRAFT")
        log({
          event: "cad.draft_rejected",
          requestId: res.getHeader("X-Request-Id"),
          projectId: res.locals.projectId,
          details: error.body.details,
        });
      res.status(error.status).json({ error: error.body });
      return;
    }
    const type = (error as { type?: string } | null)?.type;
    if (type === "entity.parse.failed" || type === "entity.too.large") {
      res.status(type === "entity.too.large" ? 413 : 400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide valid JSON within the request body size limit.",
        },
      });
      return;
    }
    log({
      event: "http.internal_error",
      requestId: res.getHeader("X-Request-Id"),
      projectId: res.locals.projectId,
      errorType: error instanceof Error ? error.name : "unknown",
    });
    res.status(500).json({
      error: {
        code: "INTERNAL_ERROR",
        message: "The server could not complete the request.",
      },
    });
  };
  app.use(handleError);
  return app;
}
