import type { MouseEvent } from "react";

/** Whether a click ended a drag that selected some of the element's text, to copy it. */
function selectedTextIn(element: Element) {
    const selection = window.getSelection();
    return !!selection && !selection.isCollapsed && selection.containsNode(element, true);
}

/** Whether a click was on the row itself, rather than on a button in it or to select its text. */
export function isRowClick(event: MouseEvent<HTMLElement>) {
    const onButton = (event.target as Element).closest("button");
    return !onButton && !selectedTextIn(event.currentTarget);
}
