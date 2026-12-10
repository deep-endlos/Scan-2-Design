import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { after, before, test } from "node:test";
import {
  cadDraftDependencies,
  API_BASE_PATH,
  cadEngineResponseSchema,
  cadPublicationEngineResponseSchema,
  floorplanVersionSchema,
  jobSchema,
  projectCadDraft,
} from "@scan-design/shared";
import { createConnection } from "mongoose";
import { createMongoDatabase } from "../../dist/repositories/database.js";
import { ScanRepository } from "../../dist/repositories/scan-repository.js";
import {
  buildCadSceneModel,
  cadSceneDependencies,
} from "@scan-design/shared/scene";
import { createApp } from "../../dist/api/app.js";
import { prepareCadDraftEdit } from "../../dist/repositories/cad-publication.js";

const artifact = {
  sourceKind: "dxf",
  sha256: "a".repeat(64),
  dxfRevision: "AC1027",
  sizeBytes: 500,
};
const sourceRef = {
  handle: "5E",
  insertPath: [{ handle: "A0", block: "DOOR", row: 1, column: 2 }],
};
const unknown = {
  status: "unknown",
  reason: "source_is_planar",
  sourceRefs: [sourceRef],
};
const measured = {
  status: "measured",
  datum: "level_floor",
  bottomMm: 0,
  topMm: 2200,
  sourceRefs: [sourceRef],
};
const draft = {
  schemaVersion: 1,
  units: "mm",
  frame: "absolute_wcs_mm",
  level: {
    id: "level_1",
    name: "Ground Floor",
    index: 0,
    elevationMm: 0,
    ceilingHeightMm: null,
    nodes: [
      { id: "node_a", x: 10000, y: 10000 },
      { id: "node_b", x: 14000, y: 10000 },
    ],
    walls: [
      {
        id: "wall_a",
        startNodeId: "node_a",
        endNodeId: "node_b",
        thicknessMm: 150,
        source: { kind: "dxf" },
        loadBearing: null,
      },
    ],
    openings: [
      {
        id: "open_a",
        wallId: "wall_a",
        kind: "door",
        offsetMm: 300,
        widthMm: 900,
        vertical: unknown,
      },
    ],
    structural: [
      {
        id: "beam_a",
        kind: "beam",
        detectedBy: "heuristic",
        status: "suggested",
        geometry: {
          shape: "polygon",
          outline: [
            { x: 10000, y: 9900 },
            { x: 14000, y: 9900 },
            { x: 14000, y: 10100 },
            { x: 10000, y: 10100 },
          ],
          holes: [],
        },
        vertical: unknown,
      },
    ],
    rooms: [],
  },
};

test("incomplete CAD drafts save unchanged and can derive a simple room after a wall edit", () => {
  const open = structuredClone(draft);
  const first = open.level.walls[0];
  open.level.nodes.push(
    { id: "node_c", x: 14000, y: 13000 },
    { id: "node_d", x: 10000, y: 13000 },
  );
  for (const [id, a, b] of [
    ["wall_b", "node_b", "node_c"],
    ["wall_c", "node_c", "node_d"],
  ])
    open.level.walls.push({ ...first, id, startNodeId: a, endNodeId: b });
  assert.deepEqual(prepareCadDraftEdit({ draft: open }, open), open);
  const closed = structuredClone(open);
  closed.level.walls.push({
    ...first,
    id: "wall_d",
    startNodeId: "node_d",
    endNodeId: "node_a",
  });
  const saved = prepareCadDraftEdit({ draft: open }, closed);
  assert.equal(saved.level.rooms.length, 1);
  assert.deepEqual(saved.level.rooms[0].holes, []);
  const wider = structuredClone(saved);
  wider.level.walls[0].thicknessMm += 5;
  assert.deepEqual(
    prepareCadDraftEdit({ draft: saved }, wider).level.rooms[0].holes,
    [],
  );
});

test("CAD draft errors distinguish schema, references and protected evidence", () => {
  const invalid = structuredClone(draft);
  invalid.level.nodes[0].x = Number.POSITIVE_INFINITY;
  assert.throws(
    () => prepareCadDraftEdit({ draft }, invalid),
    (error) =>
      error.body.details.category === "schema" &&
      error.body.details.issues[0].path.join(".") === "level.nodes.0.x",
  );
  const wrongHost = structuredClone(draft);
  wrongHost.level.openings[0].wallId = "missing_wall";
  assert.throws(
    () => prepareCadDraftEdit({ draft }, wrongHost),
    (error) =>
      error.body.details.category === "references" &&
      error.body.details.issues[0].path.join(".") === "level.openings.0.wallId",
  );
  const forged = structuredClone(draft);
  forged.level.openings[0].vertical = measured;
  assert.throws(
    () => prepareCadDraftEdit({ draft }, forged),
    (error) =>
      error.body.details.category === "protected_evidence" &&
      error.body.details.featureId === forged.level.openings[0].id,
  );
});
const bounds = { min: { x: 9000, y: 9000 }, max: { x: 15000, y: 11000 } };

test("native CAD scene preserves a polygon with a hole and explicit vertical evidence", () => {
  const sceneDraft = structuredClone(draft);
  sceneDraft.level.ceilingHeightMm = 2700;
  const [structure] = sceneDraft.level.structural;
  structure.geometry.holes.push([
    { x: 10600, y: 9960 },
    { x: 11000, y: 9960 },
    { x: 11000, y: 10040 },
    { x: 10600, y: 10040 },
  ]);
  assert.throws(
    () => buildCadSceneModel(sceneDraft),
    /elevation and footprint/,
  );
  sceneDraft.level.openings[0].vertical = measured;
  structure.vertical = { ...measured, bottomMm: 2380, topMm: 2570 };
  assert.deepEqual(
    cadSceneDependencies(sceneDraft).structuralProjectionIds,
    [],
  );
  const beam = buildCadSceneModel(sceneDraft).meshes.filter(
    ({ metadata }) => metadata.id === structure.id,
  );
  assert.equal(beam.length, 10);
  assert.equal(
    beam.find(({ meshId }) => meshId.endsWith(":top")).holes.length,
    1,
  );
  assert.equal(
    Math.min(...beam.flatMap(({ outer }) => outer.map(({ y }) => y))),
    2380,
  );
  assert.equal(
    Math.max(...beam.flatMap(({ outer }) => outer.map(({ y }) => y))),
    2570,
  );
  assert.equal(structure.confidence, undefined);
  structure.geometry.holes[0][0].x = 9900;
  assert.deepEqual(cadSceneDependencies(sceneDraft).structuralProjectionIds, [
    structure.id,
  ]);
});
const inspection = {
  modelBoundsWcs: bounds,
  layers: [],
  suggestedUnits: [],
  suggestedWallMode: null,
  suggestedRegionWcs: null,
};

function makeResult({ payload, attempt }) {
  const { projectId, sourceId, jobId, baseVersion, overrides = {} } = payload;
  const support = { sourceRefs: [sourceRef], relation: "supported_by" };
  return structuredClone({
    kind: "cad-process",
    publication: {
      schemaVersion: 1,
      status: "ok",
      operation: "extract",
      engineVersion: "test-1",
      context: { projectId, sourceId, jobId, baseVersion, attempt, artifact },
      diagnostics: [],
      registration: {
        sourceId,
        dxfSha256: artifact.sha256,
        space: "model",
        measurement: { unit: "mm", mmPerDrawingUnit: 1 },
      },
      draft,
      trace: {
        schemaVersion: 1,
        sourceSha256: artifact.sha256,
        configSha256: "b".repeat(64),
        overrides,
        selected: {
          unit: "mm",
          unitEvidence: "dimension",
          wallMode: "double_line",
          wallModeDecision: "automatic",
          regionWcs: bounds,
          regionDecision: "automatic",
        },
        stages: [
          {
            name: "read",
            inputCount: 4,
            outputCount: 3,
            rejectedCount: 1,
            elapsedMs: 1,
          },
        ],
        elements: [
          {
            ...support,
            id: "wall_a",
            kind: "wall",
            candidateIds: ["candidate_a"],
            thicknessBasis: "paired_faces",
          },
          {
            ...support,
            id: "open_a",
            kind: "opening",
            candidateIds: ["hypothesis_a"],
          },
          {
            ...support,
            id: "beam_a",
            kind: "structural",
            candidateIds: ["candidate_beam"],
          },
        ],
        unresolved: [
          {
            code: "OPEN_ROOM_LOOP",
            messageKey: "open_room_loop",
            state: "warning",
            sourceRefs: [sourceRef],
            candidateIds: ["candidate_a"],
          },
        ],
        openingAssociations: [
          {
            state: "attached",
            hypothesisId: "hypothesis_a",
            openingId: "open_a",
            wallId: "wall_a",
            wallCandidateId: "candidate_a",
            selectedAxisMm: {
              a: { x: 10300, y: 10000 },
              b: { x: 11200, y: 10000 },
            },
            sourceRefs: [sourceRef],
          },
          {
            state: "unresolved",
            hypothesisId: "hypothesis_unresolved",
            reason: "HOST_UNRESOLVED",
            competingHostIds: [],
            sourceRefs: [sourceRef],
          },
        ],
      },
    },
  });
}

function ids() {
  return {
    kind: "cad-process",
    projectId: randomUUID(),
    sourceId: randomUUID(),
    jobId: randomUUID(),
    baseVersion: null,
  };
}

test("V1 compatibility and strict V3 JSON roundtrip with a repairable open graph", () => {
  const { publication } = makeResult({ payload: ids(), attempt: 1 });
  const { trace, draft: editable, ...legacy } = publication;
  const v1 = { ...legacy, document: projectCadDraft(editable) };
  assert.equal(cadEngineResponseSchema.safeParse(v1).success, true);
  assert.deepEqual(cadPublicationEngineResponseSchema.parse(v1), v1);
  assert.deepEqual(
    cadPublicationEngineResponseSchema.parse(
      JSON.parse(JSON.stringify(publication)),
    ),
    publication,
  );
  assert.equal(cadEngineResponseSchema.safeParse(publication).success, false);
  assert.equal(v1.document.levels[0].openings.length, 0);
  assert.equal(v1.document.levels[0].structural.length, 0);
  assert.deepEqual(cadDraftDependencies(editable), {
    openingElevationIds: ["open_a"],
    structuralElevationIds: ["beam_a"],
    structuralProjectionIds: [],
  });
  assert.equal(trace.openingAssociations[1].state, "unresolved");
});

test("wire rejects invalid references, nonmetric frame and elevations, and unchecked overrides", () => {
  const cases = [
    (p) => {
      p.trace.sourceSha256 = "c".repeat(64);
    },
    (p) => {
      p.trace.selected.regionDecision = "user";
    },
    (p) => {
      p.trace.stages[0].rejectedCount = 5;
    },
    (p) => {
      p.trace.stages.push(p.trace.stages[0]);
    },
    (p) => {
      p.trace.elements[0].sourceRefs[0].insertPath[0].handle = "not a handle";
    },
    (p) => {
      p.trace.elements[0].candidateIds = [];
    },
    (p) => {
      p.trace.elements.pop();
    },
    (p) => {
      p.trace.openingAssociations[0].wallCandidateId = "other_wall";
    },
    (p) => {
      p.draft.level.walls[0].startNodeId = "missing_node";
    },
    (p) => {
      p.draft.level.walls[0].id = "node_a";
    },
    (p) => {
      p.draft.level.walls[0].heightMm = 2700;
    },
    (p) => {
      p.draft.level.nodes[1].x = Infinity;
    },
    (p) => {
      p.draft.level.openings[0].offsetMm = 3999;
    },
    (p) => {
      p.draft.level.openings[0].vertical.topMm = 0;
    },
    (p) => {
      p.draft.level.openings[0].vertical = {
        ...measured,
        sourceRefs: [{ ...sourceRef, handle: "1A" }],
      };
    },
    (p) => {
      p.draft.level.openings[0].vertical = {
        ...measured,
        status: "user_confirmed",
        confirmationId: "spoof",
      };
    },
  ];
  for (const mutate of cases) {
    const { publication } = makeResult({ payload: ids(), attempt: 1 });
    mutate(publication);
    assert.equal(
      cadPublicationEngineResponseSchema.safeParse(publication).success,
      false,
      mutate.toString(),
    );
  }
});

const uri = process.env.SD_CAD_PUBLICATION_TEST_MONGO;
const mongoTest = uri ? test : test.skip;
let connection, db, repository;
const events = [];
if (uri) {
  before(async () => {
    connection = await createConnection(uri, {
      dbName: "sd_agent19_" + randomUUID().replaceAll("-", ""),
      serverSelectionTimeoutMS: 5000,
    }).asPromise();
    db = await createMongoDatabase(connection);
    repository = new ScanRepository(db, {
      publish: async (event) => {
        events.push(event);
      },
    });
  });
  after(async () => {
    if (!connection) return;
    await connection.dropDatabase();
    await connection.close();
  });
}

async function seed(overrides) {
  const payload = { ...ids(), ...(overrides ? { overrides } : {}) };
  const { projectId, sourceId, jobId } = payload;
  const createdAt = new Date().toISOString();
  await db.put(
    "projects",
    projectId,
    {},
    {
      project: {
        id: projectId,
        name: "Contract test",
        propertyType: "office",
        source: "upload",
        status: "processing",
        currentSourceId: sourceId,
        currentJobId: jobId,
        createdAt,
        updatedAt: createdAt,
      },
      sequence: 0,
    },
  );
  const validation = { ok: true, errors: [] };
  await db.put(
    "sources",
    sourceId,
    {},
    {
      summary: {
        id: sourceId,
        projectId,
        kind: "dxf",
        originalName: "synthetic.dxf",
        mimeType: "application/dxf",
        sizeBytes: artifact.sizeBytes,
        createdAt,
        validation,
      },
      uploadKey: "staging/test",
      expiresAt: createdAt,
      verified: {
        validation,
        sha256: artifact.sha256,
        storageKey: "raw/test",
        cadArtifact: artifact,
      },
    },
  );
  await db.put(
    "jobs",
    jobId,
    { projectId, active: true },
    {
      job: {
        id: jobId,
        projectId,
        sourceId,
        kind: payload.kind,
        status: "queued",
        attempts: 0,
        progress: 0,
        createdAt,
      },
      payload,
      dispatchPending: false,
      initial: false,
    },
  );
  const attempt = await repository.claimJob(payload, 1);
  assert.ok(attempt);
  return attempt;
}

async function read(scope) {
  const saved = await repository.getCurrentFloorplan(scope);
  assert.ok(saved?.cadV3);
  return floorplanVersionSchema.parse(saved);
}

mongoTest(
  "CAD HTTP edits and trace reads are fenced by project, source and version",
  async () => {
    const attempt = await seed();
    const scope = attempt.payload;
    await repository.publishJob(attempt, makeResult(attempt));
    const version = await read(scope);
    const app = createApp({
      repository,
      storage: {},
      events: {},
      log: () => {},
      origins: [],
      deriveFloorplan: (document) => document,
    });
    const listener = app.listen(0, "127.0.0.1");
    await once(listener, "listening");
    try {
      const server = `http://127.0.0.1:${listener.address().port}${API_BASE_PATH}`;
      const route = (sourceId) =>
        `${server}/projects/${scope.projectId}/sources/${sourceId}/cad-draft/versions`;
      const endpoint = route(scope.sourceId);
      const lookup = (id) => `${endpoint}/${id}/trace`;
      const trace = await fetch(lookup(version.id));
      assert.equal(trace.status, 200);
      assert.equal(trace.headers.get("cache-control"), "private, no-store");
      const origin = await trace.json();
      assert.equal((await fetch(lookup(randomUUID()))).status, 404);
      assert.equal(
        (await fetch(`${route(randomUUID())}/${version.id}/trace`)).status,
        404,
      );
      const edit = (draft) =>
        fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseVersion: 1, draft }),
        });
      assert.equal((await edit({})).status, 422);
      const current = structuredClone(version.cadV3.draft);
      current.level.ceilingHeightMm = 2600;
      const saved = await edit(current);
      assert.equal(saved.status, 201);
      const next = floorplanVersionSchema.parse(await saved.json());
      assert.equal(next.cadV3.draft.level.ceilingHeightMm, 2600);
      assert.equal(next.cadV3.draft.level.openings[0].id, "open_a");
      assert.equal(
        next.cadV3.draft.level.openings[0].vertical.status,
        "unknown",
      );
      assert.deepEqual(await (await fetch(lookup(next.id))).json(), origin);
      assert.equal((await edit(current)).status, 409);
    } finally {
      await new Promise((resolve, reject) =>
        listener.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);

mongoTest(
  "roundtrip, scoped trace lookup, idempotent publication and immutable draft edits",
  async () => {
    const attempt = await seed();
    const scope = attempt.payload;
    const result = makeResult(attempt);
    const original = await repository.publishJob(attempt, result);
    assert.equal(original.outcome, "published");
    assert.equal(jobSchema.parse(original.value).status, "done");
    assert.equal(
      (await repository.publishJob(attempt, result)).outcome,
      "already_published",
    );
    assert.equal((await repository.getProject(scope)).status, "layout_review");
    const version = await read(scope);
    const lookup = { ...scope, floorplanVersionId: version.id };
    const evidence = await repository.getCadExtractionTrace(lookup);
    assert.deepEqual(evidence.trace, result.publication.trace);
    assert.deepEqual(evidence.ref, version.cadV3.traceRef);
    assert.equal(
      await repository.getCadExtractionTrace({
        ...lookup,
        projectId: randomUUID(),
      }),
      null,
    );
    assert.equal(
      await repository.getCadExtractionTrace({
        ...lookup,
        sourceId: randomUUID(),
      }),
      null,
    );
    assert.equal(
      (await repository.getSource(scope)).verified.storageKey,
      "raw/test",
    );
    assert.equal(
      (await repository.getSource(scope)).verified.sha256,
      artifact.sha256,
    );
    await assert.rejects(
      () => repository.requestValidation(scope.projectId, 1, "review"),
      {
        body: {
          code: "CAD_V3_3D_DEPENDENCIES",
          message:
            "Accept or enter opening dimensions and review structural elevations before generating 3D.",
          details: {
            openingElevationIds: ["open_a"],
            structuralElevationIds: ["beam_a"],
            structuralProjectionIds: [],
          },
        },
      },
    );
    await assert.rejects(
      () =>
        repository.saveFloorplan({
          ...scope,
          baseVersion: 1,
          document: version.document,
          createdBy: "user",
        }),
      (error) => error.body?.code === "CAD_V3_INVALID_DRAFT",
    );

    const edit = structuredClone(version.cadV3.draft);
    edit.level.openings[0].vertical = measured;
    await assert.rejects(
      () => repository.saveCadDraft({ ...scope, baseVersion: 1, draft: edit }),
      (error) => error.body?.code === "CAD_V3_INVALID_DRAFT",
    );
    edit.level.ceilingHeightMm = 2700;
    edit.level.openings[0].vertical = {
      status: "user_confirmed",
      datum: "level_floor",
      bottomMm: 0,
      topMm: 2200,
      confirmationId: "confirmation_1",
      sourceRefs: [sourceRef],
    };
    edit.level.structural[0].status = "dismissed";
    await repository.saveCadDraft({ ...scope, baseVersion: 1, draft: edit });
    const next = await read(scope);
    assert.equal(next.parentVersionId, version.id);
    assert.equal(next.document.levels[0].openings[0].id, "open_a");
    assert.equal(next.cadV3.draft.level.structural[0].id, "beam_a");
    assert.equal(next.document.levels[0].openings[0].heightMm, 2200);
    assert.deepEqual(
      await repository.getCadExtractionTrace({
        ...lookup,
        floorplanVersionId: next.id,
      }),
      evidence,
    );
    assert.equal(
      (await repository.getFloorplanVersion({ ...scope, version: 1 })).cadV3
        .draft.level.openings[0].vertical.status,
      "unknown",
    );
    assert.equal(
      (await repository.requestValidation(scope.projectId, 2, "review")).job
        .status,
      "queued",
    );
    await assert.rejects(
      () => repository.saveCadDraft({ ...scope, baseVersion: 1, draft: edit }),
      (error) => error.body?.code === "VERSION_CONFLICT",
    );
  },
);

mongoTest(
  "V3 review records evidence and manual decision basis without creating a draft",
  async () => {
    const attempt = await seed({ unit: "mm" });
    const scope = attempt.payload;
    const { publication } = makeResult(attempt);
    const {
      context,
      diagnostics,
      engineVersion,
      operation,
      schemaVersion,
      trace,
    } = publication;
    const reviewed = await repository.publishJob(attempt, {
      kind: "cad-process",
      publication: {
        context,
        diagnostics,
        engineVersion,
        operation,
        schemaVersion,
        status: "review_required",
        inspection,
        reasons: ["AMBIGUOUS_REGION"],
        reviewEvidence: {
          schemaVersion: 1,
          sourceSha256: trace.sourceSha256,
          configSha256: trace.configSha256,
          overrides: { unit: "mm" },
          selected: { unit: "mm", unitEvidence: "user" },
          unresolved: trace.unresolved,
        },
      },
    });
    assert.equal(reviewed.value.result.outcome.status, "review_required");
    assert.equal(
      reviewed.value.result.outcome.v3.evidence.selected.unitEvidence,
      "user",
    );
    assert.deepEqual(reviewed.value.result.outcome.overrides, { unit: "mm" });
    assert.equal((await repository.getProject(scope)).status, "source_review");
    assert.equal(await repository.getCurrentFloorplan(scope), null);
  },
);

mongoTest(
  "legacy V2 publication and dimension confirmation remain readable",
  async () => {
    const attempt = await seed();
    const scope = attempt.payload;
    const { publication } = makeResult(attempt);
    const legacy = {
      ...publication.draft,
      level: { ...publication.draft.level },
    };
    legacy.level.openings = [
      { ...legacy.level.openings[0], vertical: measured },
    ];
    const document = projectCadDraft(legacy);
    const saved = await repository.publishJob(attempt, {
      kind: "cad-process",
      floorplan: { document, createdBy: "system" },
      registration: publication.registration,
    });
    assert.equal(saved.outcome, "published");
    const version = floorplanVersionSchema.parse(
      await repository.getCurrentFloorplan(scope),
    );
    assert.equal(version.cad.dimensionsConfirmed, false);
    assert.equal(version.cadV3, undefined);
    assert.equal(
      await repository.getCadExtractionTrace({
        ...scope,
        floorplanVersionId: version.id,
      }),
      null,
    );
    const edit = await repository.saveFloorplan({
      ...scope,
      baseVersion: version.version,
      document,
      createdBy: "user",
      confirmCadDimensions: true,
    });
    assert.equal(edit.value.cad.dimensionsConfirmed, true);
    assert.equal(edit.value.document.levels[0].openings[0].id, "open_a");
  },
);

mongoTest(
  "claimed lineage, stale generation and reset prevent publication",
  async () => {
    const attempt = await seed();
    const scope = attempt.payload;
    const result = makeResult(attempt);
    result.publication.context.attempt = 2;
    await assert.rejects(
      () => repository.publishJob(attempt, result),
      (error) => error.body?.code === "CAD_V3_LINEAGE_MISMATCH",
    );
    await repository.failJob(
      attempt,
      { code: "JOB_TIMEOUT", message: "Timed out" },
      true,
    );
    await repository.retryJob(scope.projectId, scope.jobId, 1);
    const next = await repository.claimJob(scope, 2);
    assert.ok(next);
    assert.equal(
      (await repository.publishJob(attempt, makeResult(attempt))).outcome,
      "stale",
    );
    await repository.resetSource(scope.projectId);
    assert.equal(
      (await repository.publishJob(next, makeResult(next))).outcome,
      "stale",
    );
    assert.equal(await repository.getCurrentFloorplan(scope), null);
    assert.equal(
      await db.count("cad_extraction_evidence", { projectId: scope.projectId }),
      0,
    );
  },
);

mongoTest(
  "Mongo write failure rolls back both draft and evidence and permits retry",
  async () => {
    const attempt = await seed();
    const scope = attempt.payload;
    const failAfterInsert = {
      ...db,
      transaction: (projectId, work) =>
        db.transaction(projectId, (session) =>
          work({
            ...session,
            async put(...args) {
              await session.put(...args);
              if (args[0] === "cad_extraction_evidence")
                throw new Error("injected evidence acknowledgement failure");
            },
          }),
        ),
    };
    const failing = new ScanRepository(failAfterInsert, {
      publish: async (event) => {
        events.push(event);
      },
    });
    await assert.rejects(
      () => failing.publishJob(attempt, makeResult(attempt)),
      /injected evidence acknowledgement failure/,
    );
    assert.equal(
      await db.count("floorplan_versions", { projectId: scope.projectId }),
      0,
    );
    assert.equal(
      await db.count("cad_extraction_evidence", { projectId: scope.projectId }),
      0,
    );
    assert.equal((await repository.getJob(scope)).job.status, "running");
    assert.equal((await repository.getProject(scope)).status, "processing");
    assert.ok(!events.some(({ projectId }) => projectId === scope.projectId));
    assert.equal(
      (await repository.publishJob(attempt, makeResult(attempt))).outcome,
      "published",
    );
    assert.equal((await read(scope)).version, 1);
  },
);
