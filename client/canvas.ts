import { ScrollView } from "@getpaseo/plugin/client/ui";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createElement, Fragment, type ComponentType } from "react";
import { View } from "react-native";

import { hostPopoversAreRawCanvas, popoverCanvas, type PopoverCanvasProps } from "./popover-canvas/index";

/**
 * The phone sheet's canvas. Paseo 0.20 stopped padding and scrolling popover bodies (getpaseo/paseo#12088): there it
 * pads 12px, scrolls the body and pins the footer below it; on older Paseo it passes the body through to the host's
 * own padded scroller. Desktop popovers pad and scroll themselves and don't use it.
 */
export function phoneCanvas(client: PluginClientContext): ComponentType<PopoverCanvasProps> {
  return popoverCanvas({ createElement, Fragment, View, ScrollView }, hostPopoversAreRawCanvas(client));
}
