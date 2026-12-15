import type { HTMLAttributes } from "react";
import "./Card.css";

// A surface that holds one thing (DESIGN.md, "Card"). It has no name or role
// of its own: the caller picks the element that fits the page and writes the
// heading, with the class card__title.

interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: "div" | "section" | "article" | "li";
}

export function Card({ as: Tag = "div", className, ...rest }: CardProps) {
  return <Tag {...rest} className={className ? `card ${className}` : "card"} />;
}
