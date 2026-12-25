import clsx from "clsx";
import { OTPInput, type SlotProps } from "input-otp";

/**
 * A field for a short code copied from another screen, with a slot for each letter, in two halves. It is a single input
 * underneath, so pasting, phone keyboards and screen readers work as they do anywhere else.
 */
export function CodeInput({ value, onChange, onComplete, length, pattern, label, error, errorId }: {
    value: string;
    onChange: (value: string) => void;

    /** Called with the code once every slot is filled. */
    onComplete: (value: string) => void;

    /** How many letters a code has. */
    length: number;

    /** Matches a character a code may have, in uppercase. Others can't be typed, and are left out of what is pasted. */
    pattern: RegExp;

    label: string;
    error?: boolean;
    errorId?: string;
}) {
    const clean = (text: string) => [...text.toUpperCase()].filter(x => pattern.test(x)).join("").slice(0, length);

    return (
        <OTPInput
            value={value}
            onChange={typed => onChange(clean(typed))}
            onComplete={(typed: string) => onComplete(clean(typed))}
            maxLength={length}
            pasteTransformer={clean}
            inputMode="text"
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            pushPasswordManagerStrategy="none"
            aria-label={label}
            aria-invalid={error}
            aria-describedby={error ? errorId : undefined}
            containerClassName="w-full flex items-center gap-5"
            render={({ slots }) => [slots.slice(0, length / 2), slots.slice(length / 2)].map((half, i) => (
                <div key={i} className="flex flex-1 gap-2">
                    {half.map((slot, j) => <Slot key={j} {...slot} error={error} />)}
                </div>
            ))}
        />
    );
}

function Slot({ char, isActive, hasFakeCaret, error }: SlotProps & { error?: boolean }) {
    return (
        <div className={clsx(
            "flex-1 h-16 flex items-center justify-center rounded-xl bg-darkless text-3xl transition-shadow duration-150",
            error ? "ring-2 ring-red" : isActive && "ring-2 ring-white"
        )}>
            {char}
            {hasFakeCaret && <div className="w-0.5 h-7 rounded-full bg-white motion-safe:animate-caret" />}
        </div>
    );
}
