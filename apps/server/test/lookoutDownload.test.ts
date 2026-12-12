import "./support/env.js";

import assert from "node:assert/strict";
import test from "node:test";

import { downloadUrlOf } from "@/lookout.js";

test("a Lookout video URL becomes its download URL, carrying the name", () => {
    assert.equal(
        downloadUrlOf("https://lookout.test/api/media/0b6c/video.mp4", "My project & more"),
        "https://lookout.test/api/media/0b6c/download.mp4?name=My+project+%26+more"
    );
});

test("a URL that isn't Lookout's public media has no download URL", () => {
    assert.equal(downloadUrlOf("https://public.lapse.test/timelapses/abc.mp4", "x"), null);
    assert.equal(downloadUrlOf("https://lookout.test/api/media/0b6c/video.webm", "x"), null);
    assert.equal(downloadUrlOf("not a url", "x"), null);
});
