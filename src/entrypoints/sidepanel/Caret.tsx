/** The blinking block that marks where the model is still writing. */
export function Caret() {
  return (
    <span
      className="ml-0.5 inline-block h-3.5 w-[2px] translate-y-[2px] bg-accent animate-pulse motion-reduce:animate-none"
      aria-hidden="true"
    />
  );
}

