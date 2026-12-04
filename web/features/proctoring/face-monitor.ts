/** Main-thread side of the face check worker. Resolves to null when face checks can't run here. */
export interface FaceCounter {
  /** Number of faces in the frame, or -1 when the check failed. The frame is transferred (and closed). */
  count(frame: ImageBitmap): Promise<number>;
  close(): void;
}

const READY_TIMEOUT_MS = 30_000;
const DETECT_TIMEOUT_MS = 5_000;

export async function createFaceCounter(): Promise<FaceCounter | null> {
  if (typeof Worker === "undefined" || typeof createImageBitmap === "undefined") return null;
  let worker: Worker;
  try {
    worker = new Worker(new URL("./face-worker.ts", import.meta.url), { type: "module" });
  } catch {
    return null;
  }
  const ready = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), READY_TIMEOUT_MS);
    worker.onmessage = (e: MessageEvent<{ type: string }>) => {
      if (e.data.type === "ready" || e.data.type === "error") {
        clearTimeout(timer);
        resolve(e.data.type === "ready");
      }
    };
    worker.onerror = () => {
      clearTimeout(timer);
      resolve(false);
    };
  });
  if (!ready) {
    worker.terminate();
    return null;
  }
  let next = 0;
  const pending = new Map<number, (n: number) => void>();
  worker.onmessage = (e: MessageEvent<{ type: string; id: number; faces: number }>) => {
    if (e.data.type !== "result") return;
    pending.get(e.data.id)?.(e.data.faces);
    pending.delete(e.data.id);
  };
  return {
    count(frame) {
      const id = ++next;
      return new Promise<number>((resolve) => {
        pending.set(id, resolve);
        setTimeout(() => {
          if (pending.delete(id)) resolve(-1);
        }, DETECT_TIMEOUT_MS);
        worker.postMessage({ type: "detect", id, frame }, [frame]);
      });
    },
    close() {
      pending.forEach((r) => r(-1));
      pending.clear();
      worker.terminate();
    },
  };
}
