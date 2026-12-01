export function characterImagePrompt(style, sheet) {
  return `${style.prompt}. Full-body character reference of a single character standing, front three-quarter view, whole figure visible from head to feet, neutral pose, simple plain light background, centered. Character: ${sheet}. No text, no watermark.`;
}
export function characterEditPrompt(style, sheet, instruction) {
  return `${style.prompt}. Same character as the reference image, keep the same identity, face and proportions, full body from head to feet on a plain light background. Apply this change: ${instruction}. Updated character: ${sheet}. No text, no watermark.`;
}
