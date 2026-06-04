import { EventEmitter } from "node:events";

class JobStore extends EventEmitter {
  constructor() {
    super();
    this.jobs = new Map();
  }

  create(job) {
    this.jobs.set(job.id, job);
    this.emit("created", job);
    return job;
  }

  get(id) {
    return this.jobs.get(id);
  }

  update(id, patch) {
    const job = this.jobs.get(id);
    if (!job) return null;
    Object.assign(job, patch);
    this.emit("updated", job);
    return job;
  }

  appendChunk(id, chunk) {
    const job = this.jobs.get(id);
    if (!job) return null;
    job.chunks.push(chunk);
    this.emit("chunk", { jobId: id, chunk });
    return job;
  }

  finish(id, result) {
    const job = this.jobs.get(id);
    if (!job) return null;
    job.status = "done";
    job.result = result;
    job.finishedAt = Date.now();
    this.emit("done", job);
    return job;
  }

  fail(id, error) {
    const job = this.jobs.get(id);
    if (!job) return null;
    job.status = "error";
    job.error = String(error?.message || error);
    job.finishedAt = Date.now();
    this.emit("failed", job);
    return job;
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (job.status === "done" || job.status === "error") return job;
    job.status = "cancelled";
    job.finishedAt = Date.now();
    job.controller?.abort();
    this.emit("cancelled", job);
    return job;
  }
}

export const jobs = new JobStore();
