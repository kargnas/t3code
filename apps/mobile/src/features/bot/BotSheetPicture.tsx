import type { ReactNode } from "react";

/** Only Android draws a moving sheet whole again for each change on it. */
export const BotSheetPicture = (props: { readonly children: ReactNode }) => props.children;
