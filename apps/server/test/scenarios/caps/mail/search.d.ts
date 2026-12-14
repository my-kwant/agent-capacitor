import { z } from 'zod';
declare const _default: import("@ajit/core/define").Capability<z.ZodObject<{
    query: z.ZodString;
}, z.core.$strip>, z.ZodObject<{
    messages: z.ZodArray<z.ZodObject<{
        from: z.ZodString;
        subject: z.ZodString;
    }, z.core.$strip>>;
}, z.core.$strip>, "one", {
    count: z.ZodObject<{
        count: z.ZodNumber;
    }, z.core.$strip>;
}>;
export default _default;
