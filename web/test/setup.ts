import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Unmount rendered trees between tests (no globals mode, so do it explicitly).
afterEach(() => cleanup());
