type TimerExtension = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };

/** Asynchronous GPU timings; never blocks the game waiting for a query. */
export class OceanGpuTimer {
  readonly milliseconds: Record<string, number> = {};
  readonly samples: Record<string, number> = {};
  private readonly extension: TimerExtension | null;
  private pending: { name: string; query: WebGLQuery }[] = [];
  private active: { name: string; query: WebGLQuery } | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.extension = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  }

  get supported(): boolean { return this.extension !== null; }

  begin(name: string): void {
    if (!this.extension || this.active || this.pending.length > 32) return;
    const query = this.gl.createQuery();
    if (!query) return;
    this.active = { name, query };
    this.gl.beginQuery(this.extension.TIME_ELAPSED_EXT, query);
  }

  end(): void {
    if (!this.extension || !this.active) return;
    this.gl.endQuery(this.extension.TIME_ELAPSED_EXT);
    this.pending.push(this.active);
    this.active = null;
  }

  poll(): void {
    if (!this.extension) return;
    const disjoint = this.gl.getParameter(this.extension.GPU_DISJOINT_EXT);
    this.pending = this.pending.filter(({ name, query }) => {
      if (!this.gl.getQueryParameter(query, this.gl.QUERY_RESULT_AVAILABLE)) return true;
      if (!disjoint) {
        const ms = this.gl.getQueryParameter(query, this.gl.QUERY_RESULT) / 1e6;
        this.milliseconds[name] = this.milliseconds[name] === undefined ? ms : this.milliseconds[name] * 0.9 + ms * 0.1;
        this.samples[name] = (this.samples[name] ?? 0) + 1;
      }
      this.gl.deleteQuery(query);
      return false;
    });
  }

  dispose(): void {
    this.end();
    for (const { query } of this.pending) this.gl.deleteQuery(query);
    this.pending = [];
  }
}
