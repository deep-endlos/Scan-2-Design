import { useEffect, useState, useRef } from "react";
import type { Project } from "@scan-design/shared";
import { request } from "../api/client";
import { boundsOf, fitPlan, planToScreen } from "../editor2d/coordinates";

const size = { width: 164, height: 112 };

export function ProjectThumbnail({ project }: { project: Project }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawnVersion, setDrawnVersion] = useState<string>();
  const { id, currentFloorplanVersionId: versionId } = project;
  useEffect(() => {
    if (!versionId) return;
    const controller = new AbortController();
    void request("getFloorplan", { params: { id }, signal: controller.signal })
      .then((version) => {
        if (controller.signal.aborted || version.id !== versionId) return;
        const level = version.document.levels[0];
        const context = canvas.current?.getContext("2d");
        if (!level?.nodes.length || !level.walls.length || !context) return;
        const nodes = new Map(level.nodes.map((node) => [node.id, node]));
        const camera = fitPlan(size, boundsOf(level.nodes));
        context.clearRect(0, 0, size.width, size.height);
        context.strokeStyle = "#346753";
        context.lineCap = "square";
        for (const wall of level.walls) {
          const start = nodes.get(wall.startNodeId);
          const end = nodes.get(wall.endNodeId);
          if (!start || !end) continue;
          const a = planToScreen(start, camera);
          const b = planToScreen(end, camera);
          context.lineWidth = Math.max(1.3, wall.thicknessMm * camera.scale);
          context.beginPath();
          context.moveTo(a.x, a.y);
          context.lineTo(b.x, b.y);
          context.stroke();
        }
        setDrawnVersion(versionId);
      })
      .catch(() => {}); // Browsing projects does not depend on a thumbnail.
    return () => controller.abort();
  }, [id, versionId]);

  const hasImage = !!versionId && drawnVersion === versionId;
  return (
    <span className="project-thumbnail" aria-hidden="true">
      <canvas
        ref={canvas}
        width={size.width}
        height={size.height}
        hidden={!hasImage}
      />
      {!hasImage && (
        <span className="plan-icon">
          <i />
          <i />
        </span>
      )}
    </span>
  );
}
