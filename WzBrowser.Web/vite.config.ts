import { vitePlugin as remix } from "@remix-run/dev";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// Path the site is served under, e.g. WZ_BASE=/wz/ to host it at example.com/wz. Defaults to the root.
const trimmed = (process.env.WZ_BASE ?? "").replace(/^\/+|\/+$/g, "");
const base = trimmed ? `/${trimmed}/` : "/";
// The router takes it without the trailing slash, so both /wz and /wz/ match.
const basename = trimmed ? `/${trimmed}` : "/";

export default defineConfig({
    base,
    plugins: [
        // SPA mode: `remix vite:build` emits a static site (build/client) with no server component,
        // so it can be hosted anywhere and still work offline once loaded.
        remix({
            ssr: false,
            basename,
            future: {
                v3_fetcherPersist: true,
                v3_relativeSplatPath: true,
                v3_throwAbortReason: true,
            },
        }),
        tailwindcss(),
    ],
    server: { port: 5173 },
});
