import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Timer, TIME_UP_RETRY_MS } from "./timer";

describe("Timer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps asking the server while the clock sits at 0:00, not just once", () => {
    const onTimeUp = vi.fn();
    render(<Timer remainingSeconds={2} syncedAt={Date.now()} totalSeconds={300} onTimeUp={onTimeUp} />);
    expect(onTimeUp).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(3000));
    expect(onTimeUp).toHaveBeenCalledTimes(1);
    // The server ends the session only after its grace period: the client must check again.
    act(() => void vi.advanceTimersByTime(TIME_UP_RETRY_MS * 4));
    expect(onTimeUp).toHaveBeenCalledTimes(5);
  });

  it("a new onTimeUp callback (e.g. after a refetch) doesn't trigger an extra check", () => {
    const first = vi.fn();
    const second = vi.fn();
    const props = { remainingSeconds: 0, syncedAt: Date.now(), totalSeconds: 300 };
    const { rerender } = render(<Timer {...props} onTimeUp={first} />);
    expect(first).toHaveBeenCalledTimes(1);
    rerender(<Timer {...props} onTimeUp={second} />);
    expect(second).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(TIME_UP_RETRY_MS));
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledTimes(1);
  });
});
