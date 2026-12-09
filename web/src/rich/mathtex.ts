/**
 * MathLive's LaTeX, made into LaTeX that KaTeX (every DogEar page, and Joplin) can typeset.
 * MathLive marks the empty slots of a formula (the denominator not written yet, say) with
 * \placeholder: in the note they're just left empty.
 */
export function cleanTex(latex: string): string {
  return latex
    .replace(/\\placeholder(?:\[[^\]]*\])?\{\}/g, '')
    .replace(/\\placeholder(?:\[[^\]]*\])?\{/g, '{')
    .trim();
}
