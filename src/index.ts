import { randomBytes } from "node:crypto";
import { Type } from "typebox";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { page, project, reader, settings, writeMetrics } from "./context.mjs";

export default function contextEconomy(pi: ExtensionAPI) {
  let config = settings({ enabled: false });
  const seen = new Set<string>();
  let pages = new Map<string, string>();
  let owner = "";
  let notice = "";
  let metricFailed = false;
  let salt = randomBytes(32);

  function notify(ctx: ExtensionContext, message: string, level: "info" | "warning") {
    try {
      if (ctx.hasUI) ctx.ui.notify(message, level);
    } catch {
      // A detached UI must not change what is sent to the model.
    }
  }

  function clearPages() {
    pages.clear();
    owner = "";
  }

  function selected(ctx: ExtensionContext) {
    return ctx.model ? ctx.model.provider + "/" + ctx.model.id : "";
  }

  function enabled(ctx: ExtensionContext) {
    const model = selected(ctx);
    return config.enabled && !!model && (config.models.includes(model) || config.models.includes("*"));
  }

  function selectReader(ctx: ExtensionContext, tools: string[]) {
    const index = tools.indexOf(reader);
    if (enabled(ctx) && tools.length > 0) {
      if (index < 0) tools.push(reader);
    } else if (index >= 0) tools.splice(index, 1);
  }

  function syncReader(ctx: ExtensionContext) {
    const tools = [...pi.getActiveTools()];
    const count = tools.length;
    selectReader(ctx, tools);
    if (count !== tools.length) pi.setActiveTools(tools);
  }

  function announce(ctx: ExtensionContext, active: boolean) {
    const state = "Pi Context Economy " + (active ? "active" : "inactive") + " (" + (selected(ctx) || "no model selected") + ")";
    if (notice !== state) notify(ctx, state, "info");
    notice = state;
  }

  pi.on("session_start", (_event, ctx) => {
    clearPages();
    seen.clear();
    salt = randomBytes(32);
    notice = "";
    metricFailed = false;
    try {
      config = settings(Reflect.get(pi.getSettings(), "contextEconomy"));
    } catch {
      config = settings({ enabled: false });
      notify(ctx, "Pi Context Economy is disabled. Check contextEconomy in settings.json.", "warning");
    }
    syncReader(ctx);
  });
  pi.on("session_shutdown", clearPages);
  pi.on("session_tree", clearPages);
  pi.on("model_select", (_event, ctx) => {
    clearPages();
    syncReader(ctx);
  });

  pi.registerTool({
    name: reader,
    label: "Read omitted tool output",
    description: "Read a page of tool output from memory without rerunning the command. Use the ref and zero-based UTF-8 byteOffset from the preview.",
    defaultActive: false,
    parameters: Type.Object({
      ref: Type.String({ pattern: "^[a-f0-9]{20}$" }),
      byteOffset: Type.Optional(Type.Integer({ minimum: 0 })),
    }),
    async execute(_id, { ref, byteOffset }, _signal, _update, ctx) {
      if (!enabled(ctx) || owner !== ctx.sessionManager.getSessionId()) {
        throw new Error("This output is unavailable in the current session.");
      }
      const text = page(pages, ref, byteOffset ?? 0, config.readMaxBytes);
      return { content: [{ type: "text", text }], details: {} };
    },
  });

  pi.on("before_agent_start", (event, ctx) => {
    clearPages();
    selectReader(ctx, event.systemPromptOptions.selectedTools);
  });

  pi.on("context_with_system", (event, ctx) => {
    clearPages();
    const active = enabled(ctx) && pi.getActiveTools().includes(reader);
    announce(ctx, active);
    if (!active) return;
    const { output, pages: current, stats } = project(event.messages, ctx.cwd, config, salt);
    if (!stats.length) return;
    owner = ctx.sessionManager.getSessionId();
    pages = current;
    if (config.metrics && !metricFailed) {
      try {
        writeMetrics(getAgentDir(), selected(ctx), config, seen, stats);
      } catch {
        metricFailed = true;
        notify(ctx, "Pi Context Economy could not save metrics. Output limits are still active.", "warning");
      }
    }
    if (pages.size) return { messages: output };
  });
}
