import { Component, type ErrorInfo, type ReactNode } from "react";
import { ErrorState } from "./Workspace";

/** Pauses before a crashed screen is put back by itself; after the last one it waits for the person. */
const remountDelaysMs = [2000, 10_000];
/** A screen that ran this long since its last crash starts counting again. */
const settledMs = 60_000;

type State = { crashed: boolean; count: number; retryAt?: number };

/**
 * Keeps a crash while drawing one screen from taking down the whole page (React removes everything otherwise,
 * leaving it blank). The screen is mounted afresh after a pause, which loads its data again, a limited number of
 * times; then it offers a retry and a reload. Moving to another screen (`resetKey`) clears it.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, State> {
  state: State = { crashed: false, count: 0 };
  private timer?: number;
  private crashedAt = 0;

  static getDerivedStateFromError(): Partial<State> {
    return { crashed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("A screen stopped working.", error, info.componentStack);
    const now = Date.now();
    const count = now - this.crashedAt > settledMs ? 1 : this.state.count + 1;
    this.crashedAt = now;
    const delay = remountDelaysMs[count - 1];
    this.setState({ count, retryAt: delay === undefined ? undefined : now + delay });
    window.clearTimeout(this.timer);
    if (delay !== undefined) this.timer = window.setTimeout(this.remount, delay);
  }

  componentDidUpdate(previous: { resetKey?: string }) {
    if (previous.resetKey === this.props.resetKey) return;
    this.crashedAt = 0;
    if (this.state.crashed) this.remount();
  }

  componentWillUnmount() {
    window.clearTimeout(this.timer);
  }

  private remount = () => {
    window.clearTimeout(this.timer);
    this.setState({ crashed: false, retryAt: undefined });
  };

  render() {
    if (!this.state.crashed) return this.props.children;
    const { retryAt, count } = this.state;
    const givenUp = count > remountDelaysMs.length;
    return (
      <ErrorState
        text={givenUp ? "This screen keeps running into a problem. Reload the page, or contact your administrator if it continues."
          : "This screen stopped working. The rest of 1Reports isn't affected."}
        retry={this.remount} retryAt={retryAt}
        action={givenUp && <button className="button" onClick={() => window.location.reload()}>Reload page</button>} />
    );
  }
}
