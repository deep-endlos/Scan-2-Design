import {
  BucketLocationConstraint,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Config } from "../config.js";
import { ApiError } from "../api/errors.js";
import type { UploadStorage } from "./upload.js";

function isStatus(error: unknown, statusCode: number) {
  return (
    error instanceof S3ServiceException &&
    error.$metadata.httpStatusCode === statusCode
  );
}

export function createS3Storage(config: Config) {
  const settings = {
    region: config.S3_REGION,
    credentials: {
      accessKeyId: config.S3_ACCESS_KEY_ID,
      secretAccessKey: config.S3_SECRET_ACCESS_KEY,
    },
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    requestChecksumCalculation: "WHEN_REQUIRED" as const,
    responseChecksumValidation: "WHEN_REQUIRED" as const,
  };
  const server = new S3Client({ ...settings, endpoint: config.S3_ENDPOINT });
  const browser = new S3Client({
    ...settings,
    endpoint: config.S3_BROWSER_ENDPOINT ?? config.S3_ENDPOINT,
  });
  const object = (key: string) => ({ Bucket: config.S3_BUCKET, Key: key });

  async function get(key: string) {
    const response = await server.send(new GetObjectCommand(object(key)), {
      abortSignal: AbortSignal.timeout(30_000),
    });
    if (!response.Body) throw new Error("S3 did not return an object body.");
    return {
      stream: response.Body.transformToWebStream(),
      length: response.ContentLength,
    };
  }

  return {
    async signUpload(key, mimeType, expiresIn) {
      return getSignedUrl(
        browser,
        new PutObjectCommand({ ...object(key), ContentType: mimeType }),
        {
          expiresIn,
          signableHeaders: new Set(["content-type"]),
        },
      );
    },
    signDownload(key, expiresIn) {
      return getSignedUrl(browser, new GetObjectCommand(object(key)), {
        expiresIn,
      });
    },
    async readStagedObject(key, limit) {
      try {
        const { stream, length } = await get(key);
        const reader = stream.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          if (length !== undefined && length > config.MAX_UPLOAD_BYTES)
            throw new ApiError(
              413,
              "FILE_TOO_LARGE",
              "The uploaded file exceeds the configured limit.",
            );
          if (length !== undefined && length > limit)
            throw new ApiError(
              422,
              "UPLOAD_SIZE_MISMATCH",
              "The uploaded size differs from the declared size.",
            );
          for (
            let chunk = await reader.read();
            !chunk.done;
            chunk = await reader.read()
          ) {
            size += chunk.value.byteLength;
            if (size > config.MAX_UPLOAD_BYTES)
              throw new ApiError(
                413,
                "FILE_TOO_LARGE",
                "The uploaded file exceeds the configured limit.",
              );
            if (size > limit)
              throw new ApiError(
                422,
                "UPLOAD_SIZE_MISMATCH",
                "The uploaded size differs from the declared size.",
              );
            chunks.push(chunk.value);
          }
          return Buffer.concat(chunks, size);
        } finally {
          await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if (isStatus(error, 404))
          throw new ApiError(
            404,
            "UPLOAD_NOT_FOUND",
            "Upload the source before completing it.",
          );
        throw new ApiError(
          503,
          "STORAGE_UNAVAILABLE",
          "Object storage could not read the upload.",
        );
      }
    },
    async writeVerifiedObject(key, bytes, contentType) {
      try {
        await server.send(
          new PutObjectCommand({
            ...object(key),
            ContentType: contentType,
            Body: bytes,
            IfNoneMatch: "*",
          }),
          { abortSignal: AbortSignal.timeout(30_000) },
        );
      } catch (error) {
        if (!isStatus(error, 412))
          throw new ApiError(
            503,
            "STORAGE_UNAVAILABLE",
            "Object storage could not retain the verified upload.",
          );
      }
    },
    async deleteStagedObject(key) {
      await server.send(new DeleteObjectCommand(object(key)), {
        abortSignal: AbortSignal.timeout(15_000),
      });
    },
    async *listObjects(prefix: string) {
      let token: string | undefined;
      do {
        const page = await server.send(
          new ListObjectsV2Command({
            Bucket: config.S3_BUCKET,
            Prefix: prefix,
            ContinuationToken: token,
          }),
          { abortSignal: AbortSignal.timeout(30_000) },
        );
        for (const { Key, LastModified } of page.Contents ?? []) {
          if (Key && LastModified)
            yield { key: Key, lastModified: LastModified };
        }
        token = page.NextContinuationToken;
      } while (token);
    },
    async readObject(key) {
      return (await get(key)).stream;
    },
    async writeDerivedObject({ key, contentType, bytes }) {
      await server.send(
        new PutObjectCommand({
          ...object(key),
          ContentType: contentType,
          Body: bytes,
        }),
        { abortSignal: AbortSignal.timeout(30_000) },
      );
    },
    async initializeBucket() {
      try {
        await server.send(new HeadBucketCommand({ Bucket: config.S3_BUCKET }), {
          abortSignal: AbortSignal.timeout(15_000),
        });
      } catch (error) {
        if (!isStatus(error, 404)) throw error;
        try {
          const location = Object.values(BucketLocationConstraint).find(
            (value) => value === config.S3_REGION,
          );
          await server.send(
            new CreateBucketCommand({
              Bucket: config.S3_BUCKET,
              ...(location
                ? {
                    CreateBucketConfiguration: { LocationConstraint: location },
                  }
                : {}),
            }),
            { abortSignal: AbortSignal.timeout(15_000) },
          );
        } catch (createError) {
          if (!(
            createError instanceof S3ServiceException &&
            createError.name === "BucketAlreadyOwnedByYou"
          ))
            throw createError;
        }
      }
    },
    close() {
      server.destroy();
      browser.destroy();
    },
  } satisfies UploadStorage & {
    listObjects(
      prefix: string,
    ): AsyncIterable<{ key: string; lastModified: Date }>;
    initializeBucket(): Promise<void>;
    close(): void;
  };
}
