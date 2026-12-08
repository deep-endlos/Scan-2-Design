import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  CadArtifactAccess,
  CadArtifactIdentity,
} from "@scan-design/shared";
import { CadSourceViewer, createCadArtifactSource } from "../index";
import type { CadSource, CadSourceView } from "../index";

export interface HarnessInput {
  id: string;
  artifact: CadArtifactIdentity;
  expire?: boolean;
  renewWith?: CadArtifactIdentity;
}

declare global {
  interface Window {
    cadTest: {
      select(input: HarnessInput | null): void;
      view: CadSourceView | null;
      stages: string[];
      readyMs: number;
      resize(width: number, height: number): void;
    };
  }
}

function Harness() {
  const [source, setSource] = useState<CadSource | null>(null);
  const [size, setSize] = useState({ width: 1140, height: 740 });
  const [started, setStarted] = useState(0);
  const harnessWindow = window;
  const previous = harnessWindow.cadTest;
  harnessWindow.cadTest = {
    ...previous,
    select(input) {
      setStarted(performance.now());
      if (!input) return setSource(null);
      const access = (renew: boolean): CadArtifactAccess => ({
        schemaVersion: 1,
        sourceId: input.id,
        artifact: renew ? (input.renewWith ?? input.artifact) : input.artifact,
        download: {
          url: new URL(
            `/local-fixture/${input.id}${renew ? "?renewed" : ""}`,
            location.href,
          ).href,
          expiresAt: new Date(
            input.expire && !renew ? 0 : Date.now() + 600_000,
          ).toISOString(),
        },
      });
      setSource(
        createCadArtifactSource(access(false), () =>
          Promise.resolve(access(true)),
        ),
      );
    },
    stages: previous?.stages ?? [],
    view: previous?.view ?? null,
    readyMs: previous?.readyMs ?? 0,
    resize: (width, height) => setSize({ width, height }),
  };
  return (
    <main style={size}>
      <CadSourceViewer
        source={source}
        onStateChange={(state) =>
          harnessWindow.cadTest.stages.push(state.status)
        }
        onViewChange={(view) => {
          harnessWindow.cadTest.view = view;
          if (view) harnessWindow.cadTest.readyMs = performance.now() - started;
        }}
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
