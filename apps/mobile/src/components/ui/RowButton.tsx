import { Button, type ButtonProps } from "./Button";

export type RowButtonProps = Pick<
  ButtonProps,
  | "label"
  | "accessibilityLabel"
  | "accessibilityHint"
  | "onPress"
  | "disabled"
  | "fullWidth"
  | "size"
> & { readonly tone: "primary" | "text" };

/** A `Button` for the rows of a long list, where one that is cheap to mount matters. */
export function RowButton(props: RowButtonProps) {
  return <Button {...props} />;
}
