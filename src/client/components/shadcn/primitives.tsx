import { createContext, useContext, type ComponentProps, type HTMLAttributes } from "react";

// Local adaptations of shadcn's composable slots. The Studio keeps Virality's
// existing CSS theme and native control behavior.
export const StudioPrimitives = createContext(false);
export function useStudioPrimitives() {
  return useContext(StudioPrimitives);
}

export function Card({ as: Component = "div", ...props }: HTMLAttributes<HTMLElement> & {
  as?: "div" | "section" | "article" | "ul" | "li" | "dl";
}) {
  return <Component data-slot="card" {...props} />;
}

export function Badge(props: ComponentProps<"span">) {
  return <span data-slot="badge" {...props} />;
}

export function Input(props: ComponentProps<"input">) {
  return <input data-slot="input" {...props} />;
}

export function Button({ type = "button", ...props }: ComponentProps<"button">) {
  return <button data-slot="button" type={type} {...props} />;
}


export function Textarea(props: ComponentProps<"textarea">) {
  return <textarea data-slot="textarea" {...props} />;
}

export function NativeSelect(props: ComponentProps<"select">) {
  return <select data-slot="native-select" {...props} />;
}
