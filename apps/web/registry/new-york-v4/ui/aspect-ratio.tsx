import { cn } from '@dory/web-utils';

function AspectRatio({ ratio = 1, className, style, ...props }: React.ComponentProps<'div'> & { ratio?: number }) {
    return <div data-slot="aspect-ratio" style={{ aspectRatio: ratio, ...style }} className={cn('relative', className)} {...props} />;
}

export { AspectRatio };
