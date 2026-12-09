/** Cubicle-owned Cordis row, staged in each employee's private ACP profile. */
export const name = "cubicle-employee-instructions";
export const inject = ["systemPrompt"];

/** @param {any} ctx @param {{ text: string }} config */
export function apply(ctx, config) {
  ctx.effect(() => ctx.systemPrompt.section({
    name,
    order: ctx.systemPrompt.getSectionOrder("DEPLOYMENT_PERSONA_PREFIX") + 1,
    text: config.text,
    interpolate: false,
  }));
}
