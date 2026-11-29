import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Env } from "../env.js";
import type { Step } from "../pipeline/run.js";
import { runImport, type ImportParams } from "./run.js";

/** ImportFilesWorkflow: one run per import job (PV10, PV-61). */
export class ImportFilesWorkflow extends WorkflowEntrypoint<Env, ImportParams> {
  async run(event: WorkflowEvent<ImportParams>, step: WorkflowStep): Promise<string> {
    return runImport(this.env, event.payload, step as unknown as Step);
  }
}
