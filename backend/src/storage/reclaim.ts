import type { Database } from "../repositories/database.js";
import type { createS3Storage } from "./s3.js";

const retentionMs = 24 * 60 * 60 * 1000;
const stagingKey = /^[\w-]+\/[\w-]+$/;
const cadDerivative =
  /^[\w-]+\/[\w-]+\/[a-f0-9]{64}\/derived\/[\w-]+\/[1-9]\d*\/[a-f0-9]{64}\.dxf$/;
const derivativeKey =
  /^[\w-]+\/[\w-]+\/[a-f0-9]{64}\/derived\/[a-f0-9]{64}\.png$/;

/** Sweep only generated keys in this deployment's storage namespace. */
export async function reclaimStorage(
  database: Database,
  storage: Pick<
    ReturnType<typeof createS3Storage>,
    "listObjects" | "deleteStagedObject"
  >,
  prefix: string,
  now = Date.now(),
) {
  if (!/^[\w-]+(?:\/[\w-]+)*$/.test(prefix))
    throw new Error("Invalid storage namespace");
  const cutoff = now - retentionMs;
  const staging = prefix + "/staging/";
  const raw = prefix + "/raw/";
  const expired = await database.expiredUploads(
    new Date(cutoff).toISOString(),
    staging,
  );
  for (const { summary, uploadKey } of expired) {
    const { id, projectId } = summary;
    if (uploadKey !== staging + projectId + "/" + id) continue;
    await database.transaction(projectId, async (session) => {
      const source = await session.get("sources", { _id: id, projectId });
      if (!source || source.verified || Date.parse(source.expiresAt) > cutoff)
        return;
      const record = await session.get("projects", { _id: projectId });
      if (record?.pendingSourceId === id) {
        delete record.pendingSourceId;
        await session.put("projects", projectId, {}, record);
      }
      await session.removeSource({ _id: id, projectId });
    });
  }

  for await (const { key, lastModified } of storage.listObjects(staging)) {
    const path = key.slice(staging.length);
    if (
      !key.startsWith(staging) ||
      lastModified.getTime() > cutoff ||
      !stagingKey.test(path)
    )
      continue;
    const [projectId, id] = path.split("/");
    if (!projectId || !id) continue;
    const source = await database.get("sources", { _id: id, projectId });
    // An old staged object can be a replay against an already completed upload.
    if (
      !source ||
      (source.uploadKey === key && Date.parse(source.expiresAt) <= cutoff)
    ) {
      await storage.deleteStagedObject(key);
    }
  }

  // Scan uploads are copied to their verified keys on completion, so anything
  // still staged after the retention period was abandoned.
  for await (const { key, lastModified } of storage.listObjects(
    prefix + "/scan-staging/",
  )) {
    if (
      key.startsWith(prefix + "/scan-staging/") &&
      lastModified.getTime() <= cutoff
    )
      await storage.deleteStagedObject(key);
  }

  for await (const { key, lastModified } of storage.listObjects(raw)) {
    const path = key.slice(raw.length);
    if (
      !key.startsWith(raw) ||
      lastModified.getTime() > cutoff ||
      (!derivativeKey.test(path) && !cadDerivative.test(path))
    )
      continue;
    const [projectId, sourceId] = path.split("/");
    if (!projectId || !sourceId) continue;
    // Each rendition key includes its claim generation. Check running attempts
    // before published references so an attempt completing during the scan is kept.
    if (
      await database.count("jobs", { projectId, sourceId, status: "running" })
    )
      continue;
    const source = await database.get("sources", { _id: sourceId, projectId });
    if (
      source?.verified?.derivativeKey === key ||
      source?.raster?.rasterKey === key ||
      (await database.count("floorplan_versions", {
        projectId,
        sourceId,
        "document.levels.underlay.assetKey": key,
      }))
    )
      continue;
    // A past page job is provenance. Only current source metadata and immutable
    // floorplan versions provide access to a retained rendition.
    await storage.deleteStagedObject(key);
  }
}
