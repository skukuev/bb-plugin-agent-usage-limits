import type { JSX as ReactJSX } from "react";

declare global {
  namespace JSX {
    // dnd-kit still refers to the global JSX namespace removed in React 19.
    type Element = ReactJSX.Element;
    type IntrinsicElements = ReactJSX.IntrinsicElements;
  }
}
