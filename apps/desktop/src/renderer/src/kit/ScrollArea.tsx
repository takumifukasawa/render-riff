/**
 * ScrollArea (UI01): a scrolling box. The scrollbars are the designed ones (kit.css styles every
 * scrollbar of the app: thin, token colours, same on every OS); this part is the named container
 * (`axis`, min-size 0 so flex children can shrink).
 */
import { forwardRef, type HTMLAttributes } from 'react';

export type ScrollAreaProps = HTMLAttributes<HTMLDivElement> & {
  axis?: 'y' | 'x' | 'both';
};

export const ScrollArea = forwardRef<HTMLDivElement, ScrollAreaProps>(function ScrollArea(
  { axis = 'y', className, ...rest },
  ref,
) {
  return (
    <div
      ref={ref}
      data-axis={axis}
      className={`rr-scroll${className ? ` ${className}` : ''}`}
      {...rest}
    />
  );
});
