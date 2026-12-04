import svg from "@/assets/ardham-avuthundaa.svg?raw";

/**
 * Original illustration for the sign-in page: one figure asks "అర్థమవుతుందా? Ardham avuthundaa?",
 * the other answers "Ardhamaindhi!". Inlined so it picks up the theme's colours (light and dark)
 * and the page's Telugu font. The SVG carries its own title and description for screen readers.
 */
export function LoginIllustration({ className }: { className?: string }) {
  return (
    <div
      className={className}
      // Static, repo-owned asset (no user input).
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
