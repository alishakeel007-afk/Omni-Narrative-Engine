"use client";

import type { ReactNode } from "react";
import { createRoot as createReactRoot, type Root } from "react-dom/client";
import { ConfirmationProvider } from "../components/ui/confirmation";

type TestRoot = Pick<Root, "render" | "unmount">;

export function createRoot(container: Parameters<typeof createReactRoot>[0]): TestRoot {
  const root = createReactRoot(container);
  return {
    render(children: ReactNode) {
      root.render(<ConfirmationProvider>{children}</ConfirmationProvider>);
    },
    unmount() {
      root.unmount();
    },
  };
}
