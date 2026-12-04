import { describe, expect, it } from "vitest";
import { floorplanFixtures } from "@scan-design/shared/fixtures";
import type {
  FloorplanVersion,
  Project,
  ProjectStatus,
  VersionValidation,
} from "@scan-design/shared";
import { canTransition } from "../src/api/transitions.js";

const timestamp = "2026-12-04T00:00:00.000Z";
const plan: FloorplanVersion = {
  id: "v1",
  projectId: "p",
  sourceId: "s",
  version: 1,
  createdBy: "system",
  createdAt: timestamp,
  document: structuredClone(floorplanFixtures["with-columns"]),
};
for (const level of plan.document.levels) {
  level.ceilingHeightMm = 2700;
  for (const room of level.rooms) room.type = "living";
  for (const element of level.structural) element.status = "confirmed";
}
const project = (status: ProjectStatus): Project => ({
  id: "p",
  name: "Home",
  propertyType: "apartment",
  status,
  source: "upload",
  currentSourceId: "s",
  currentFloorplanVersionId: "v1",
  createdAt: timestamp,
  updatedAt: timestamp,
});
const report = (
  stage: VersionValidation["stage"],
  passed: boolean,
): VersionValidation => ({
  floorplanVersionId: "v1",
  version: 1,
  stage,
  report: {
    passed,
    issues: passed
      ? []
      : [
          {
            code: "OPEN_ROOM_LOOP",
            severity: "error",
            message: "Close the room loop.",
          },
        ],
  },
  createdAt: timestamp,
});

describe("project transitions", () => {
  it("requires successful upload verification from draft", () => {
    const good = {
      event: "upload_verified",
      validation: { ok: true, errors: [] },
    } as const;
    expect(
      canTransition(project("draft"), null, null, {
        ...good,
        validation: { ok: true, errors: [] },
      }),
    ).toBe("source_uploaded");
    expect(
      canTransition(project("draft"), null, null, {
        event: "upload_verified",
        validation: { ok: false, errors: ["UNSUPPORTED_FORMAT"] },
      }),
    ).toBeNull();
    expect(
      canTransition(project("source_review"), null, null, {
        ...good,
        validation: { ok: true, errors: [] },
      }),
    ).toBeNull();
  });

  it("starts and recovers source jobs at their respective stages", () => {
    expect(
      canTransition(project("source_uploaded"), null, null, {
        event: "job_enqueued",
        initial: true,
      }),
    ).toBe("processing");
    expect(
      canTransition(project("source_review"), null, null, {
        event: "job_enqueued",
        initial: false,
      }),
    ).toBe("processing");
    expect(
      canTransition(project("draft"), null, null, {
        event: "job_enqueued",
        initial: true,
      }),
    ).toBeNull();
    expect(
      canTransition(project("processing"), null, null, {
        event: "source_failed",
        initial: true,
      }),
    ).toBe("source_uploaded");
    expect(
      canTransition(project("processing"), null, null, {
        event: "source_failed",
        initial: false,
      }),
    ).toBe("source_review");
    expect(
      canTransition(project("layout_review"), null, null, {
        event: "source_failed",
        initial: false,
      }),
    ).toBeNull();
  });

  it("requires inspection and a published version before advancing to layout review", () => {
    expect(
      canTransition(project("processing"), null, null, {
        event: "source_inspected",
      }),
    ).toBe("source_review");
    expect(
      canTransition(project("draft"), null, null, {
        event: "source_inspected",
      }),
    ).toBeNull();
    expect(
      canTransition(project("processing"), null, null, {
        event: "initial_floorplan",
      }),
    ).toBeNull();
    expect(
      canTransition(project("processing"), plan, null, {
        event: "initial_floorplan",
      }),
    ).toBe("layout_review");
    expect(
      canTransition(project("source_review"), plan, null, {
        event: "initial_floorplan",
      }),
    ).toBe("layout_review");
    expect(
      canTransition(project("source_review"), { ...plan, id: "other" }, null, {
        event: "initial_floorplan",
      }),
    ).toBeNull();
  });

  it("requires a current passing review and explicit ceiling height to generate the model", () => {
    const check = (
      version: FloorplanVersion,
      result: VersionValidation | null,
    ) =>
      canTransition(project("layout_review"), version, result, {
        event: "generate_model",
      });
    expect(check(plan, report("review", true))).toBe("model_review");
    expect(check(plan, null)).toBeNull();
    expect(check(plan, report("review", false))).toBeNull();
    expect(check(plan, report("final", true))).toBeNull();
    expect(check(plan, { ...report("review", true), version: 3 })).toBeNull();
    const unconfirmed = structuredClone(plan);
    unconfirmed.document.levels[0]!.ceilingHeightMm = null;
    expect(check(unconfirmed, report("review", true))).toBeNull();
  });

  it("requires an exact failed final report and a new edit to recover", () => {
    expect(
      canTransition(project("model_review"), plan, report("final", false), {
        event: "final_failed",
      }),
    ).toBe("validation_failed");
    expect(
      canTransition(project("model_review"), plan, report("review", false), {
        event: "final_failed",
      }),
    ).toBeNull();
    expect(
      canTransition(project("model_review"), plan, report("final", true), {
        event: "final_failed",
      }),
    ).toBeNull();
    const saved = { ...plan, id: "v2", version: 2, parentVersionId: plan.id };
    expect(
      canTransition(project("validation_failed"), plan, null, {
        event: "edit",
        saved,
      }),
    ).toBe("model_review");
    expect(
      canTransition(project("validation_failed"), plan, null, {
        event: "edit",
        saved: plan,
      }),
    ).toBeNull();
    expect(
      canTransition(project("ready_for_design"), plan, null, {
        event: "edit",
        saved,
      }),
    ).toBe("model_review");
    expect(
      canTransition(project("layout_review"), plan, null, {
        event: "edit",
        saved,
      }),
    ).toBe("layout_review");
  });

  it("requires a passing final report, room types, and resolved structure", () => {
    const check = (
      version: FloorplanVersion,
      result: VersionValidation | null,
    ) =>
      canTransition(project("model_review"), version, result, {
        event: "design_ready",
      });
    expect(check(plan, report("final", true))).toBe("ready_for_design");
    expect(check(plan, null)).toBeNull();
    expect(check(plan, report("review", true))).toBeNull();
    expect(check(plan, report("final", false))).toBeNull();
    const missingType = structuredClone(plan);
    missingType.document.levels[0]!.rooms[0]!.type = null;
    expect(check(missingType, report("final", true))).toBeNull();
    const unresolved = structuredClone(plan);
    unresolved.document.levels[0]!.structural[0]!.status = "suggested";
    expect(check(unresolved, report("final", true))).toBeNull();
  });

  it("resets every pre-design stage", () => {
    const stages = [
      "draft",
      "source_uploaded",
      "processing",
      "source_review",
      "layout_review",
      "model_review",
      "validation_failed",
    ] as const;
    for (const status of stages)
      expect(
        canTransition(project(status), plan, null, { event: "reset" }),
      ).toBe("draft");
    expect(
      canTransition(project("ready_for_design"), plan, null, {
        event: "reset",
      }),
    ).toBeNull();
  });
});
