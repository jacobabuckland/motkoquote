import type { HTMLAttributes } from "react";

// A quiet panel: a surface-coloured block, no border, no shadow. Depth in this
// system comes from blocks of colour. Never nest a Card inside a Card, and
// prefer full-width rows with dividers to a Card around every list item.
export const Card = ({
  className = "",
  ...props
}: HTMLAttributes<HTMLDivElement>) => (
  <div className={`rounded-card bg-surface p-5 ${className}`} {...props} />
);
