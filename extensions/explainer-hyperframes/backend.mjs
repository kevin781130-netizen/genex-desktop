export async function activate() {
  return {
    async tool(name, args, ctx) {
      if (name !== "workflow") {
        throw Object.assign(new Error("Unknown explainer tool."), { code: "unknown-tool" });
      }
      if (!ctx.project || !ctx.directory) {
        throw Object.assign(new Error("Open a dedicated explainer project first."), { code: "no-project" });
      }
      if (ctx.signal?.aborted) {
        throw Object.assign(new Error("Invocation canceled."), { code: "canceled" });
      }
      if (args?.stage !== "check" && args?.stage !== "render") {
        throw Object.assign(new Error("Stage must be check or render."), { code: "invalid-stage" });
      }
      const commands = [
        ["hyperframes", "--version"],
        ["hyperframes", "doctor"],
        ["hyperframes", "lint"],
        ["hyperframes", "check"],
      ];
      if (args.stage === "render") {
        commands.push(["hyperframes", "render", "--output", "renders/explainer.mp4"]);
      }
      return {
        status: "not-executed",
        workingDirectory: "explainer",
        commands,
        output: args.stage === "render" ? "explainer/renders/explainer.mp4" : null,
        rules: [
          "Use a dedicated explainer workspace, never an existing game or drama project.",
          "Use only an explicitly installed local HyperFrames CLI.",
          "Check the workspace and output real paths; refuse links or paths escaping the project.",
          "Stop on the first failed command; do not overwrite an existing output.",
          "Do not install packages, use cloud rendering or publish automatically.",
          "Return actual command results and validate the rendered video before claiming success.",
        ],
      };
    },
  };
}
