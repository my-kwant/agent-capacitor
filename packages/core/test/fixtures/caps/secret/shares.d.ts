import { z } from 'zod';
declare const _default: import("@ajit/core/define").Capability<z.ZodUndefined, z.ZodObject<{
    shares: z.ZodArray<z.ZodObject<{
        name: z.ZodString;
        usedGB: z.ZodNumber;
    }, z.core.$strip>>;
}, z.core.$strip>, "one", {
    total: z.ZodObject<{
        usedGB: z.ZodNumber;
    }, z.core.$strip>;
    names: z.ZodArray<z.ZodString>;
    broken: z.ZodNumber;
}>;
export default _default;
