import { formatGBP } from "@/lib/format";

// THE MONEY RULE, in one place.
//
// Every monetary amount in the product renders in the display face with
// tabular numerals. Money is never set in body type again — an amount is the
// thing the contractor came to the screen for, and it should look like it was
// stamped on a document, not typed into a form.
//
// Always render money through this component rather than calling formatGBP
// into a bare <span>: that's what keeps the rule true as screens get added,
// and it's the single place to change if the formatting ever moves.
type Props = {
  /** Amount in POUNDS (never pence) — matches formatGBP and the DB columns. */
  amount: number;
  /**
   * `row` for amounts inside a list row or a body line (the default),
   * `hero` for the one big figure a screen is built around.
   */
  size?: "row" | "hero" | "total" | "large" | "figure";
  className?: string;
  "data-testid"?: string;
};

const sizeClasses: Record<NonNullable<Props["size"]>, string> = {
  row: "text-lg",
  total: "text-3xl",
  large: "text-4xl",
  figure: "text-2xl",
  hero: "hero-money",
};

// The hero figure shrinks to fit rather than wrap or clip: £128,450.00 must sit
// on one line at 320px. 0.64em is the widest an Archivo 800 wdth-112 character
// runs, and 40px of the viewport is the two gutters.
const heroFit = (text: string): React.CSSProperties => ({
  fontSize: `min(clamp(44px, 15vw, 68px), calc((100vw - 40px) / ${(text.length * 0.64).toFixed(2)}))`,
});

export const Money = ({ amount, size = "row", className = "", "data-testid": dataTestId }: Props) => {
  const text = formatGBP(amount);
  return (
    <span
      className={`display whitespace-nowrap ${sizeClasses[size]} ${className}`}
      style={size === "hero" ? heroFit(text) : undefined}
      data-testid={dataTestId}
    >
      {text}
    </span>
  );
};
