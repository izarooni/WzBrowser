import type { LinksFunction } from "@remix-run/node";
import { Links, Meta, Outlet, Scripts, ScrollRestoration, isRouteErrorResponse, useRouteError } from "@remix-run/react";
import { useEffect, type ReactNode } from "react";
import { AppShell } from "./components/shell";
import { ConnectionProvider } from "./lib/connection";
import { WorkspaceProvider } from "./lib/workspace";
import stylesheet from "./tailwind.css?url";

const base = import.meta.env.BASE_URL;

export const links: LinksFunction = () => [
        { rel: "stylesheet", href: stylesheet },
        { rel: "icon", href: `${base}favicon.ico`, sizes: "16x16 24x24 32x32 48x48" },
        { rel: "apple-touch-icon", href: `${base}icon-192.png` },
        { rel: "manifest", href: `${base}manifest.webmanifest` },
];

// Runs before first paint so the saved theme applies without a flash. Dark unless the toggle saved "light".
const themeScript = `var d=true;try{d=localStorage.getItem('wzbrowser.theme')!=='light'}catch(e){}if(d)document.documentElement.classList.add('dark')`;

export function Layout({ children }: { children: ReactNode }) {
        return (
                <html lang="en" suppressHydrationWarning>
                        <head>
                                <meta charSet="utf-8" />
                                <meta name="viewport" content="width=device-width, initial-scale=1" />
                                <meta name="theme-color" content="#4f46e5" />
                                <title>WzBrowser</title>
                                <script dangerouslySetInnerHTML={{ __html: themeScript }} />
                                <Meta />
                                <Links />
                        </head>
                        <body>
                                {children}
                                <ScrollRestoration />
                                <Scripts />
                        </body>
                </html>
        );
}

export default function App() {
        // Cache the app shell so it keeps loading when the host is unreachable. API calls are never intercepted.
        useEffect(() => {
                if (import.meta.env.PROD && "serviceWorker" in navigator) {
                        navigator.serviceWorker.register(`${base}sw.js`).catch(() => { /* e.g. insecure context; app still works online */ });
                }
        }, []);

        return (
                <ConnectionProvider>
                        <WorkspaceProvider>
                                <AppShell>
                                        <Outlet />
                                </AppShell>
                        </WorkspaceProvider>
                </ConnectionProvider>
        );
}

export function HydrateFallback() {
        return (
                <div className="grid min-h-dvh place-items-center text-sm text-zinc-500">
                        <span className="animate-pulse">Loading WzBrowser…</span>
                </div>
        );
}

export function ErrorBoundary() {
        const error = useRouteError();
        const message = isRouteErrorResponse(error)
                ? `${error.status} ${error.statusText}`
                : error instanceof Error ? error.message : "Unknown error";
        return (
                <ConnectionProvider>
                        <WorkspaceProvider>
                                <AppShell>
                                        <div className="mx-auto max-w-lg space-y-6 px-6 py-24 text-center">
                                                <h1 className="text-2xl font-semibold">Something went wrong</h1>
                                                <p className="font-mono text-sm text-zinc-500">{message}</p>
                                                <a href={base} className="btn-primary">Back to start</a>
                                        </div>
                                </AppShell>
                        </WorkspaceProvider>
                </ConnectionProvider>
        );
}
