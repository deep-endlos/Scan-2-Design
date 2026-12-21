import { Schema } from "mongoose";
import type { ClientSession, Connection, Model } from "mongoose";
import {
  jobKindSchema,
  jobStatusSchema,
  projectSourceSchema,
  projectStatusSchema,
  propertyTypeSchema,
  sourceKindSchema,
  uploadMimeTypeSchema,
  validationStageSchema,
} from "@scan-design/shared";
import type {
  CadStoredEvidence,
  FloorplanVersion,
  Job,
  Project,
  SourceRecord,
  SourceSummary,
  StoredJob,
  VersionValidation,
} from "@scan-design/shared";
import type { ScanRecord } from "../scan/record.js";

export interface ProjectRecord {
  project: Project;
  sequence: number;
  pendingSourceId?: string;
  drawStarter?: "rectangle" | "one-bedroom";
  ownerAccountId?: string;
}

export interface JobRecord extends StoredJob {
  dispatchPending: boolean;
  lastRetryAttempt?: number;
  initial: boolean;
}

interface Collections {
  projects: ProjectRecord;
  sources: SourceRecord;
  floorplan_versions: FloorplanVersion;
  jobs: JobRecord;
  validation_reports: VersionValidation;
  cad_extraction_evidence: CadStoredEvidence;
  scans: ScanRecord;
}
type Collection = keyof Collections;

interface IndexFields {
  projectId?: string;
  version?: number;
  stage?: string;
  createdAt?: string;
  active?: boolean;
}
type Lookup = IndexFields & {
  _id?: string;
  sourceId?: string;
  status?: Job["status"];
  "document.levels.underlay.assetKey"?: string;
  ownerAccountId?: string | { $exists: false };
  currentSourceId?: null;
  currentFloorplanVersionId?: null;
};
interface Row extends IndexFields {
  _id: string;
  sourceId?: string;
  revision?: number;
}
interface ListOptions {
  offset?: number;
  limit?: number;
  order?: "version" | "createdAt";
}
interface SourceFields extends Omit<SourceRecord, "summary" | "verified"> {
  storageKey?: string;
  sha256?: string;
  derivativeKey?: string;
  cadArtifact?: NonNullable<SourceRecord["verified"]>["cadArtifact"];
}

export interface DataSession {
  get<K extends Collection>(
    collection: K,
    filter: Lookup,
  ): Promise<Collections[K] | null>;
  list<K extends Collection>(
    collection: K,
    filter: Lookup,
    options?: ListOptions,
  ): Promise<Collections[K][]>;
  count(collection: Collection, filter: Lookup): Promise<number>;
  removeSource(scope: { _id: string; projectId: string }): Promise<void>;
  put<K extends Collection>(
    collection: K,
    id: string,
    fields: IndexFields,
    value: Collections[K],
  ): Promise<void>;
}

export interface Database extends DataSession {
  expiredUploads(before: string, staging: string): Promise<SourceRecord[]>;
  transaction<T>(
    projectId: string,
    work: (session: DataSession) => Promise<T>,
  ): Promise<T>;
}

const mixed = Schema.Types.Mixed;
const requiredString = { type: String, required: true };
const requiredNumber = { type: Number, required: true };
const requiredBoolean = { type: Boolean, required: true };

function writeRow(collection: Collection, value: Collections[Collection]) {
  switch (collection) {
    case "projects": {
      const {
        project,
        sequence,
        pendingSourceId,
        drawStarter,
        ownerAccountId,
      } = value as ProjectRecord;
      const { id, ...fields } = project;
      return {
        _id: id,
        ...fields,
        sequence,
        pendingSourceId,
        drawStarter,
        ownerAccountId,
      };
    }
    case "sources": {
      const { summary, verified, ...fields } = value as SourceRecord;
      const { id, ...source } = summary;
      return {
        _id: id,
        ...fields,
        ...source,
        storageKey: verified?.storageKey,
        sha256: verified?.sha256,
        cadArtifact: verified?.cadArtifact,
        derivativeKey: verified?.derivativeKey,
      };
    }
    case "floorplan_versions": {
      const { id, ...version } = value as FloorplanVersion;
      return { _id: id, ...version };
    }
    case "jobs": {
      const { job, ...fields } = value as JobRecord;
      const { id, ...execution } = job;
      return { _id: id, ...execution, ...fields };
    }
    case "validation_reports":
      return value as VersionValidation;
    case "cad_extraction_evidence": {
      const evidence = value as CadStoredEvidence;
      return {
        ...evidence,
        projectId: evidence.ref.projectId,
        sourceId: evidence.ref.sourceId,
      };
    }
    case "scans": {
      const scan = value as ScanRecord;
      return {
        _id: scan.id,
        projectId: scan.projectId,
        active: scan.active,
        createdAt: scan.createdAt,
        record: scan,
      };
    }
  }
}

function readRow<K extends Collection>(
  collection: K,
  row: Row,
): Collections[K] {
  const { _id, ...fields } = row;
  let value: Collections[Collection];
  switch (collection) {
    case "projects": {
      const {
        sequence,
        pendingSourceId,
        drawStarter,
        ownerAccountId,
        ...project
      } = fields as Record<string, unknown> &
        Pick<
          ProjectRecord,
          "sequence" | "pendingSourceId" | "drawStarter" | "ownerAccountId"
        >;
      delete project.revision;
      value = {
        project: { ...project, id: _id } as Project,
        sequence,
        pendingSourceId,
        drawStarter,
        ownerAccountId,
      };
      break;
    }
    case "sources": {
      const {
        uploadKey,
        expiresAt,
        storageKey,
        sha256,
        cadArtifact,
        derivativeKey,
        dxfInfo,
        layerPreview,
        pdf,
        raster,
        scale,
        ...record
      } = fields as Record<string, unknown> & SourceFields;
      const summary = { ...record, id: _id } as SourceSummary;
      value = {
        summary,
        uploadKey,
        expiresAt,
        dxfInfo,
        layerPreview,
        pdf,
        raster,
        scale,
        ...(storageKey && sha256 && summary.validation?.ok
          ? {
              verified: {
                storageKey,
                sha256,
                ...(cadArtifact ? { cadArtifact } : {}),
                ...(derivativeKey ? { derivativeKey } : {}),
                validation: { ...summary.validation, ok: true as const },
              },
            }
          : {}),
      };
      break;
    }
    case "floorplan_versions":
      value = { ...fields, id: _id } as FloorplanVersion;
      break;
    case "jobs": {
      const { payload, dispatchPending, lastRetryAttempt, initial, ...job } =
        fields as Record<string, unknown> & Omit<JobRecord, "job">;
      delete job.active;
      value = {
        job: { ...job, id: _id } as Job,
        payload,
        dispatchPending,
        lastRetryAttempt,
        initial,
      };
      break;
    }
    case "validation_reports": {
      delete fields.projectId;
      value = fields as VersionValidation;
      break;
    }
    case "cad_extraction_evidence": {
      delete fields.projectId;
      delete fields.sourceId;
      value = fields as CadStoredEvidence;
      break;
    }
    case "scans":
      value = (fields as unknown as { record: ScanRecord }).record;
      break;
  }
  return value as Collections[K];
}

export async function createMongoDatabase(
  connection: Connection,
): Promise<Database> {
  const definitions = {
    projects: {
      name: requiredString,
      propertyType: {
        type: String,
        required: true,
        enum: propertyTypeSchema.options,
      },
      source: {
        type: String,
        required: true,
        enum: projectSourceSchema.options,
      },
      status: {
        type: String,
        required: true,
        enum: projectStatusSchema.options,
      },
      currentSourceId: String,
      currentFloorplanVersionId: String,
      currentJobId: String,
      thumbnailKey: String,
      createdAt: requiredString,
      updatedAt: requiredString,
      sequence: requiredNumber,
      pendingSourceId: String,
      drawStarter: { type: String, enum: ["rectangle", "one-bedroom"] },
      ownerAccountId: String,
      revision: Number,
    },
    sources: {
      projectId: requiredString,
      kind: { type: String, required: true, enum: sourceKindSchema.options },
      originalName: requiredString,
      mimeType: {
        type: String,
        enum: uploadMimeTypeSchema.options,
        required: true,
      },
      sizeBytes: requiredNumber,
      createdAt: requiredString,
      storageKey: String,
      sha256: String,
      cadArtifact: mixed,
      derivativeKey: String,
      uploadKey: requiredString,
      expiresAt: requiredString,
      validation: mixed,
      dxfInfo: mixed,
      layerPreview: mixed,
      pdf: mixed,
      raster: mixed,
      scale: mixed,
    },
    floorplan_versions: {
      projectId: requiredString,
      sourceId: requiredString,
      version: requiredNumber,
      parentVersionId: String,
      createdBy: { type: String, enum: ["system", "user"], required: true },
      createdAt: requiredString,
      changeNote: String,
      document: { type: mixed, required: true },
      cad: mixed,
      cadV3: mixed,
    },
    jobs: {
      projectId: requiredString,
      sourceId: requiredString,
      kind: { type: String, enum: jobKindSchema.options, required: true },
      status: { type: String, enum: jobStatusSchema.options, required: true },
      progress: requiredNumber,
      attempts: requiredNumber,
      createdAt: requiredString,
      startedAt: String,
      finishedAt: String,
      error: mixed,
      result: mixed,
      retryable: Boolean,
      dispatchPending: requiredBoolean,
      active: requiredBoolean,
      lastRetryAttempt: Number,
      initial: requiredBoolean,
      payload: { type: mixed, required: true },
    },
    validation_reports: {
      projectId: requiredString,
      floorplanVersionId: requiredString,
      version: requiredNumber,
      createdAt: requiredString,
      stage: {
        type: String,
        enum: validationStageSchema.options,
        required: true,
      },
      report: { type: mixed, required: true },
    },
    cad_extraction_evidence: {
      projectId: requiredString,
      sourceId: requiredString,
      ref: { type: mixed, required: true },
      artifact: { type: mixed, required: true },
      engineVersion: requiredString,
      diagnostics: { type: mixed, required: true },
      trace: { type: mixed, required: true },
    },
    scans: {
      projectId: requiredString,
      active: requiredBoolean,
      createdAt: requiredString,
      record: { type: mixed, required: true },
    },
  };
  const indexes = {
    projects: [
      [{ createdAt: -1, _id: -1 }, false],
      [{ ownerAccountId: 1, createdAt: -1, _id: -1 }, false],
    ],
    sources: [
      [{ projectId: 1 }, false],
      [{ expiresAt: 1, _id: 1 }, false],
    ],
    floorplan_versions: [[{ projectId: 1, version: -1 }, true]],
    jobs: [
      [{ active: 1, _id: 1 }, false],
      [{ projectId: 1 }, false],
    ],
    validation_reports: [[{ projectId: 1, version: 1, stage: 1 }, true]],
    cad_extraction_evidence: [],
    scans: [
      [{ active: 1, _id: 1 }, false],
      // One live scan intent per project.
      [{ projectId: 1 }, true, { active: true }],
    ],
  } as const;

  const models = Object.fromEntries(
    (Object.keys(definitions) as Collection[]).map((collection) => {
      const schema = new Schema<Row>(
        { _id: requiredString, ...definitions[collection] },
        { versionKey: false, minimize: false },
      );
      for (const [fields, unique, partial] of indexes[collection])
        schema.index(fields, {
          unique,
          ...(partial ? { partialFilterExpression: partial } : {}),
        });
      return [
        collection,
        connection.model<Row>("sd_" + collection, schema, "sd_" + collection),
      ];
    }),
  ) as Record<Collection, Model<Row>>;
  await Promise.all(Object.values(models).map((model) => model.init()));

  function session(clientSession: ClientSession | null): DataSession {
    return {
      async get<K extends Collection>(collection: K, filter: Lookup) {
        const row = await models[collection]
          .findOne(filter)
          .session(clientSession)
          .lean()
          .exec();
        return row ? readRow(collection, row) : null;
      },
      async list<K extends Collection>(
        collection: K,
        filter: Lookup,
        options: ListOptions = {},
      ) {
        const query = models[collection]
          .find(filter)
          .sort(options.order ? { [options.order]: -1, _id: -1 } : { _id: 1 })
          .skip(options.offset ?? 0)
          .session(clientSession)
          .lean();
        if (options.limit) query.limit(options.limit);
        return (await query.exec()).map((row) => readRow(collection, row));
      },
      count(collection, filter) {
        return models[collection]
          .countDocuments(filter)
          .session(clientSession)
          .exec();
      },
      async removeSource(scope) {
        await models.sources.deleteOne(scope).session(clientSession).exec();
      },
      async put(collection, id, fields, value) {
        const replacement = {
          ...writeRow(collection, value),
          ...fields,
          _id: id,
        };
        if (collection === "cad_extraction_evidence") {
          await models[collection].create([replacement], {
            session: clientSession ?? undefined,
          });
          return;
        }
        await models[collection]
          .replaceOne({ _id: id }, replacement, {
            upsert: true,
            session: clientSession ?? undefined,
            ignoreUndefined: true,
          })
          .exec();
      },
    };
  }

  return {
    ...session(null),
    async expiredUploads(before, staging) {
      const rows = await models.sources
        .find({
          expiresAt: { $lte: before },
          storageKey: { $exists: false },
          uploadKey: { $regex: new RegExp("^" + staging) },
        })
        .sort({ expiresAt: 1, _id: 1 })
        .limit(100)
        .lean()
        .exec();
      return rows.map((row) => readRow("sources", row));
    },
    transaction(projectId, work) {
      return connection.transaction(async (clientSession) => {
        // Increment a lock field before reading dependent documents. The project
        // replacement removes that field within the same transaction.
        await models.projects
          .updateOne(
            { _id: projectId },
            { $inc: { revision: 1 } },
            { session: clientSession },
          )
          .exec();
        return work(session(clientSession));
      });
    },
  };
}
