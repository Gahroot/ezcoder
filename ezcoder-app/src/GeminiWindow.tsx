import { lazy, Suspense, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { restoreTarget } from "./agent";

const GeminiSubscription = lazy(() =>
  import("./GeminiSubscription").then((module) => ({ default: module.GeminiSubscription })),
);

function Ready({ onReady }: { onReady?: () => void }): null {
  useLayoutEffect(() => onReady?.(), [onReady]);
  return null;
}

export function GeminiWindow({
  children,
  onReady,
}: {
  children: ReactNode;
  onReady?: () => void;
}): React.ReactElement | null {
  const [kind, setKind] = useState<"local" | "gemini">();
  useEffect(() => {
    let active = true;
    void restoreTarget().then((target) => {
      if (active) setKind(target?.target?.kind === "gemini-subscription" ? "gemini" : "local");
    });
    return () => {
      active = false;
    };
  }, []);
  if (!kind) return null;
  if (kind === "local") return <>{children}</>;
  return (
    <Suspense fallback={null}>
      <GeminiSubscription />
      <Ready onReady={onReady} />
    </Suspense>
  );
}
