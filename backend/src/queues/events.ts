import { projectEventSchema } from "@scan-design/shared";
import type { ProjectEvent } from "@scan-design/shared";
import type { Redis } from "ioredis";

export interface ProjectEvents {
  publish(event: ProjectEvent): Promise<void>;
  subscribe(
    projectId: string,
    listener: (event: ProjectEvent) => void,
  ): () => void;
}

export async function createRedisEvents(redis: Redis, prefix: string) {
  const channel = prefix + ":project-events";
  const subscriber = redis.duplicate({ lazyConnect: true });
  const listeners = new Map<string, Set<(event: ProjectEvent) => void>>();
  subscriber.on("error", () =>
    console.error(JSON.stringify({ event: "sse.redis_error" })),
  );
  subscriber.on("message", (name, message) => {
    if (name !== channel) return;
    try {
      const decoded: unknown = JSON.parse(message);
      const result = projectEventSchema.safeParse(decoded);
      if (result.success) {
        for (const listener of listeners.get(result.data.projectId) ?? [])
          listener(result.data);
      }
    } catch {
      console.error(JSON.stringify({ event: "sse.invalid_message" }));
    }
  });
  try {
    await subscriber.connect();
    await subscriber.subscribe(channel);
  } catch (error) {
    subscriber.disconnect();
    throw error;
  }
  return {
    async publish(event) {
      await redis.publish(channel, JSON.stringify(event));
    },
    subscribe(projectId, listener) {
      const group = listeners.get(projectId) ?? new Set();
      group.add(listener);
      listeners.set(projectId, group);
      return () => {
        group.delete(listener);
        if (!group.size) listeners.delete(projectId);
      };
    },
    close: () => subscriber.disconnect(),
  } satisfies ProjectEvents & { close(): void };
}

export async function emit(events: ProjectEvents, event: ProjectEvent) {
  try {
    await events.publish(event);
  } catch {
    console.error(
      JSON.stringify({
        event: "sse.publish_failed",
        projectId: event.projectId,
      }),
    );
  }
}
