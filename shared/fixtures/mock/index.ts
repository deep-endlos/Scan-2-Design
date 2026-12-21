import { http, HttpResponse, type PathParams, type RequestHandler } from "msw";
import type { z } from "zod";
import {
  API_BASE_PATH,
  apiRoutes,
  idSchema,
  type ApiError,
} from "../../src/contracts/index.js";
import { mockRasterBytes } from "./assets.js";
import {
  fail,
  MockApiError,
  MockState,
  mockRasterPath,
  mockUploadPath,
  type MockApiOptions,
} from "./state.js";

export type { MockApiOptions } from "./state.js";

function json(payload: unknown, status = 200): Response {
  return Response.json(payload, { status });
}

type MockRequest = { request: Request; params: PathParams };

function withErrors(
  handler: (input: MockRequest) => Response | Promise<Response>,
) {
  return async (input: MockRequest): Promise<Response> => {
    try {
      return await handler(input);
    } catch (error) {
      if (!(error instanceof MockApiError)) throw error;
      return json({ error: error.body } satisfies ApiError, error.status);
    }
  };
}

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    fail(
      422,
      "INVALID_REQUEST",
      "Request payload is invalid.",
      parsed.error.issues.map(({ path, message }) => ({
        path: path.map(String),
        message,
      })),
    );
  }
  return parsed.data;
}

async function readBody<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<z.output<S>> {
  const payload: unknown = await request
    .json()
    .catch(() => fail(400, "INVALID_REQUEST", "Expected a JSON body."));
  return parse(schema, payload);
}

function eventResponse(
  state: MockState,
  projectId: string,
  request: Request,
): Response {
  const encoder = new TextEncoder();
  let dispose: (() => void) | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(": connected\n\n"));
      const unsubscribe = state.subscribe((event) => {
        if (event.projectId === projectId) {
          controller.enqueue(
            encoder.encode(
              `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
            ),
          );
        }
      });
      function abort() {
        dispose?.();
        controller.close();
      }
      dispose = () => {
        unsubscribe();
        request.signal.removeEventListener("abort", abort);
      };
      if (request.signal.aborted) abort();
      else request.signal.addEventListener("abort", abort, { once: true });
    },
    cancel() {
      dispose?.();
    },
  });
  return new HttpResponse(body, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    },
  });
}

export function createMockApiHandlers(
  options: MockApiOptions = {},
): RequestHandler[] {
  const state = new MockState(options);
  const routes = apiRoutes;
  const url = (path: string) =>
    new URL(`${API_BASE_PATH}${path}`, state.origin).href;
  const storageUrl = (path: string) => new URL(path, state.origin).href;
  const getId = (value: unknown) => parse(idSchema, value);
  const getProject = (id: unknown) => state.project(getId(id));

  return [
    http.get(
      url(routes.listProjects.path),
      withErrors(({ request }) => {
        const query = Object.fromEntries(new URL(request.url).searchParams);
        const { page, pageSize } = parse(
          routes.listProjects.query,
          Object.fromEntries(
            Object.entries(query).map(([key, value]) => [key, Number(value)]),
          ),
        );
        return json(state.list(page, pageSize));
      }),
    ),
    http.post(
      url(routes.createProject.path),
      withErrors(async ({ request }) =>
        json(
          state.create(await readBody(request, routes.createProject.body)),
          201,
        ),
      ),
    ),
    http.get(
      url(routes.getProject.path),
      withErrors(({ params }) => json(state.details(getId(params.id)))),
    ),
    http.post(
      url(routes.startDrawing.path),
      withErrors(async ({ params, request }) =>
        json(
          state.startDrawing(
            getProject(params.id),
            (await readBody(request, routes.startDrawing.body)).starter,
          ),
        ),
      ),
    ),
    http.post(
      url(routes.createScannerPairing.path),
      withErrors(() =>
        fail(
          503,
          "NOT_IMPLEMENTED",
          "Scanner pairing requires the NestLIKE account integration.",
        ),
      ),
    ),
    http.patch(
      url(routes.patchProject.path),
      withErrors(async ({ params, request }) =>
        json(
          state.patch(
            getProject(params.id),
            await readBody(request, routes.patchProject.body),
          ),
        ),
      ),
    ),

    http.post(
      url(routes.presignSource.path),
      withErrors(async ({ params, request }) =>
        json(
          state.presign(
            getProject(params.id),
            await readBody(request, routes.presignSource.body),
          ),
          201,
        ),
      ),
    ),
    http.post(
      url(routes.completeSource.path),
      withErrors(({ params }) => {
        const project = getProject(params.id);
        return json(
          state.complete(
            project,
            state.source(project, getId(params.sourceId)),
          ),
          202,
        );
      }),
    ),
    http.get(
      url(routes.getSource.path),
      withErrors(({ params }) =>
        json(
          state.describeSource(
            state.source(getProject(params.id), getId(params.sourceId)),
          ),
        ),
      ),
    ),
    http.get(
      url(routes.getLayerPreview.path),
      withErrors(({ params }) =>
        json(
          state.preview(
            state.source(getProject(params.id), getId(params.sourceId)),
          ),
        ),
      ),
    ),
    http.post(
      url(routes.selectPdfPage.path),
      withErrors(async ({ params, request }) => {
        const project = getProject(params.id);
        const source = state.source(project, getId(params.sourceId));
        const { page } = await readBody(request, routes.selectPdfPage.body);
        return json(state.page(project, source, page), 202);
      }),
    ),
    http.post(
      url(routes.calibrateSource.path),
      withErrors(async ({ params, request }) => {
        const project = getProject(params.id);
        const source = state.source(project, getId(params.sourceId));
        return json(
          state.calibrate(
            project,
            source,
            await readBody(request, routes.calibrateSource.body),
          ),
          201,
        );
      }),
    ),
    http.post(
      url(routes.normalizeSource.path),
      withErrors(async ({ params, request }) => {
        const project = getProject(params.id);
        const source = state.source(project, getId(params.sourceId));
        return json(
          state.normalize(
            project,
            source,
            await readBody(request, routes.normalizeSource.body),
          ),
          202,
        );
      }),
    ),
    http.post(
      url(routes.resetSource.path),
      withErrors(({ params }) => json(state.reset(getProject(params.id)))),
    ),

    http.get(
      url(routes.getJob.path),
      withErrors(({ params }) =>
        json(state.job(getProject(params.id), getId(params.jobId)).record),
      ),
    ),
    http.post(
      url(routes.retryJob.path),
      withErrors(async ({ params, request }) => {
        const project = getProject(params.id);
        const { failedAttempt } = await readBody(request, routes.retryJob.body);
        return json(
          state.retry(
            project,
            state.job(project, getId(params.jobId)),
            failedAttempt,
          ),
          202,
        );
      }),
    ),
    http.get(
      url(routes.getFloorplan.path),
      withErrors(({ params }) => json(state.floorplan(getProject(params.id)))),
    ),
    http.get(
      url(routes.listFloorplanVersions.path),
      withErrors(({ params }) =>
        json(state.listVersions(getProject(params.id))),
      ),
    ),
    http.post(
      url(routes.createFloorplanVersion.path),
      withErrors(async ({ params, request }) =>
        json(
          state.save(
            getProject(params.id),
            await readBody(request, routes.createFloorplanVersion.body),
          ),
          201,
        ),
      ),
    ),
    http.post(
      url(routes.validateFloorplan.path),
      withErrors(async ({ params, request }) => {
        const result = state.validate(
          getProject(params.id),
          await readBody(request, routes.validateFloorplan.body),
        );
        return json(result, "jobId" in result ? 202 : 200);
      }),
    ),
    http.post(
      url(routes.transitionProject.path),
      withErrors(async ({ params, request }) =>
        json(
          state.transition(
            getProject(params.id),
            await readBody(request, routes.transitionProject.body),
          ),
        ),
      ),
    ),
    http.get(
      url(routes.projectEvents.path),
      withErrors(({ params, request }) =>
        eventResponse(state, getProject(params.id).id, request),
      ),
    ),

    http.put(
      storageUrl(mockUploadPath),
      withErrors(async ({ params, request }) => {
        await state.putUpload(getId(params.sourceId), request);
        return new HttpResponse(null, { status: 204 });
      }),
    ),
    http.get(
      storageUrl(mockRasterPath),
      withErrors(({ params }) => {
        if (!state.hasRaster(getId(params.sourceId)))
          fail(404, "SOURCE_NOT_FOUND", "Raster was not found.");
        return new HttpResponse(mockRasterBytes(), {
          headers: { "Content-Type": "image/png" },
        });
      }),
    ),
  ];
}
