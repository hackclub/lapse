import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/router";
import Icon from "@hackclub/icons";
import clsx from "clsx";
import { Skeleton } from "skullet/react";

import { api } from "@/api";
import { useAuth } from "@/hooks/useAuth";

import RootLayout from "@/components/layout/RootLayout";
import { ProfilePicture } from "@/components/entity/ProfilePicture";
import { Button } from "@/components/ui/Button";
import { CodeInput } from "@/components/ui/CodeInput";

/** The letters a code is made of. Anything else typed is a slip. */
const IN_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]$/;
const CODE_LENGTH = 6;

const FAILED = "Something went wrong. Check your connection and try again.";

type Step =
    | { is: "loading" }
    | { is: "typing"; error?: string }
    | { is: "asking"; code: string; answering?: "approve" | "deny"; error?: string }
    | { is: "approved" }
    | { is: "denied" };

/** The letters of a code as it was in the link, without the dash. */
function lettersOf(code: unknown) {
    return typeof code === "string" ? [...code.toUpperCase()].filter(x => IN_CODE.test(x)).join("").slice(0, CODE_LENGTH) : "";
}

/** A code as the TV shows it. */
function formatCode(letters: string) {
    return letters.length > 3 ? `${letters.slice(0, 3)}-${letters.slice(3)}` : letters;
}

function needsSignIn(error: unknown) {
    return typeof error === "object" && error !== null && "code" in error &&
        (error.code === "REAUTHENTICATION_REQUIRED" || error.code === "UNAUTHORIZED");
}

/** The TV across the room, so it is plain which screen this is about. */
function Television({ children, glow = false }: { children: ReactNode; glow?: boolean }) {
    return (
        <div className="flex flex-col items-center w-full max-w-72" aria-hidden>
            <div className={clsx(
                "w-full aspect-video rounded-2xl border-4 border-slate bg-darker flex items-center justify-center transition-shadow duration-500",
                glow && "shadow-[0_0_64px_-12px_var(--color-green)]"
            )}>
                {children}
            </div>
            <div className="h-3 w-10 bg-slate" />
            <div className="h-1.5 w-28 rounded-full bg-slate" />
        </div>
    );
}

/**
 * Signing in on a TV: it shows a QR code that leads here, and this page asks whether to go ahead. See `tvSignIn.ts`
 * on the server.
 *
 * It always asks, even though the user is signed in and the code came with the link. Approving signs the TV in as
 * them, so if a link alone were enough, sending somebody one would be all it took to see what they keep private.
 */
export default function Page() {
    const router = useRouter();
    const auth = useAuth(false);

    const [step, setStep] = useState<Step>({ is: "loading" });
    const [typed, setTyped] = useState("");
    const [isChecking, setIsChecking] = useState(false);
    const hasStarted = useRef(false);

    const signIn = useCallback((code: string) => {
        const redirect = encodeURIComponent(`/tv?code=${code}`);
        router.push(`/auth?force=1&redirect=${redirect}`);
    }, [router]);

    const find = useCallback(async (code: string) => {
        setIsChecking(true);
        try {
            const res = await api.auth.findTvSignIn({ code });
            setStep(res.ok ? { is: "asking", code: res.data.code } : { is: "typing", error: res.message });
        }
        catch (error) {
            if (needsSignIn(error)) {
                signIn(code);
                return;
            }

            setStep({ is: "typing", error: FAILED });
        }

        setIsChecking(false);
    }, [signIn]);

    useEffect(() => {
        if (!router.isReady || auth.isLoading || hasStarted.current)
            return;

        hasStarted.current = true;
        const code = lettersOf(router.query["code"]);
        setTyped(code);

        if (!auth.currentUser)
            signIn(code);
        else if (code)
            find(code);
        else
            setStep({ is: "typing" });
    }, [router.isReady, router.query, auth.isLoading, auth.currentUser, find, signIn]);

    async function answer(code: string, approve: boolean) {
        setStep({ is: "asking", code, answering: approve ? "approve" : "deny" });
        try {
            const res = await api.auth.answerTvSignIn({ code, approve });
            setStep(!res.ok ? { is: "typing", error: res.message } : approve ? { is: "approved" } : { is: "denied" });
        }
        catch (error) {
            if (needsSignIn(error)) {
                signIn(code);
                return;
            }

            setStep({ is: "asking", code, error: FAILED });
        }
    }

    const shown = step.is === "loading" ? { is: "asking" as const, code: formatCode(typed) || "BCD-FGH" } : step;

    return (
        <RootLayout title="Sign in on your TV - Lapse">
            <div className="min-h-full flex items-center justify-center px-6 py-10">
                <div className="w-full max-w-sm flex flex-col items-center gap-8 text-center">
                    {shown.is === "typing" && (
                        <form onSubmit={(ev: FormEvent) => ev.preventDefault()} className="w-full flex flex-col items-center gap-8">
                            <div className="flex flex-col gap-2">
                                <h1 className="text-3xl font-bold">Sign in on your TV</h1>
                                <p className="text-muted text-lg">Enter the code your TV is showing.</p>
                            </div>

                            <div className="w-full flex flex-col gap-3">
                                <CodeInput
                                    value={typed}
                                    onChange={letters => {
                                        setTyped(letters);
                                        setStep({ is: "typing" });
                                    }}
                                    onComplete={find}
                                    length={CODE_LENGTH}
                                    pattern={IN_CODE}
                                    label="Code on your TV"
                                    error={shown.error !== undefined}
                                    errorId="code-error"
                                />
                                {shown.error && <p id="code-error" role="alert" className="text-red">{shown.error}</p>}
                            </div>

                            <Button
                                onClick={() => find(typed)}
                                disabled={isChecking || typed.length !== CODE_LENGTH}
                                kind="primary"
                                className="w-full h-14! text-lg"
                            >
                                {isChecking ? "Checking..." : "Continue"}
                            </Button>
                        </form>
                    )}

                    {shown.is === "asking" && (
                        <Skeleton loading={step.is === "loading"} label="Finding your TV">
                            <div className="w-full flex flex-col items-center gap-8">
                                <Television>
                                    <span className="font-mono text-2xl font-bold tracking-widest">{shown.code}</span>
                                </Television>

                                <div className="flex flex-col gap-2">
                                    <h1 className="text-3xl font-bold">Sign in on this TV?</h1>
                                    <p className="text-muted text-lg">
                                        Make sure your TV is showing <b className="text-smoke whitespace-nowrap">{shown.code}</b>.
                                    </p>
                                </div>

                                <div className="flex items-center gap-3 text-left">
                                    <ProfilePicture user={auth.currentUser} size="md" />
                                    <div className="flex flex-col leading-tight min-w-0">
                                        <span className="font-bold truncate">{auth.currentUser?.displayName ?? "Your name"}</span>
                                        <span className="text-muted truncate">@{auth.currentUser?.handle ?? "handle"}</span>
                                    </div>
                                </div>

                                <p>
                                    <b>Did somebody send you this link or code? Don&apos;t continue.</b> Whoever has that TV would
                                    see everything in your account, private timelapses too. They can&apos;t change anything.
                                </p>

                                <div className="w-full flex flex-col gap-3">
                                    {shown.error && <p role="alert" className="text-red">{shown.error}</p>}

                                    <Button
                                        onClick={() => answer(shown.code, true)}
                                        disabled={shown.answering !== undefined}
                                        kind="primary"
                                        className="w-full h-14! text-lg"
                                    >
                                        {shown.answering === "approve" ? "Signing in..." : "Yes, it's my TV"}
                                    </Button>

                                    <Button
                                        onClick={() => answer(shown.code, false)}
                                        disabled={shown.answering !== undefined}
                                        className="w-full h-14! text-lg"
                                    >
                                        This isn&apos;t my TV
                                    </Button>
                                </div>

                            </div>
                        </Skeleton>
                    )}

                    {shown.is === "approved" && (
                        <div role="status" className="w-full flex flex-col items-center gap-8">
                            <Television glow>
                                <Icon glyph="checkmark" size={72} className="text-green" />
                            </Television>
                            <div className="flex flex-col gap-2">
                                <h1 className="text-3xl font-bold">You&apos;re signed in</h1>
                                <p className="text-muted text-lg">Your TV will catch up in a moment.</p>
                                <p className="text-muted text-sm">To sign it out from here, go to Settings, then Connected services.</p>
                            </div>
                        </div>
                    )}

                    {shown.is === "denied" && (
                        <div role="status" className="w-full flex flex-col items-center gap-8">
                            <div className="flex flex-col gap-2">
                                <h1 className="text-3xl font-bold">Nothing was signed in</h1>
                                <p className="text-muted text-lg">That code no longer works. If somebody sent it to you, they can&apos;t get into your account with it.</p>
                            </div>
                            <Button href="/" className="w-full h-14! text-lg">Go to Lapse</Button>
                        </div>
                    )}
                </div>
            </div>
        </RootLayout>
    );
}
