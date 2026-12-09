// Renders a highlight shared from Clew. Links look like https://getclew.com/h/#<payload>, where
// <payload> is the share JSON, raw-DEFLATE compressed (RFC 1951) and base64url-encoded without
// padding. The fragment never reaches the server; it's decoded here, in the browser.
//
// The payload is untrusted. Text only ever goes in through textContent, URLs must be http(s), and
// everything is capped to the limits in the share format (version 1).

(function () {
    "use strict";

    var APP_ID = "6477902274";
    var SUPPORTED_VERSION = 1;

    var MAX_DECODED_BYTES = 2 * 1024 * 1024;
    var MAX_TEXT = 20000;        // highlight text and note
    var MAX_FIELD = 1000;        // titles, names, page numbers and the like
    var MAX_HIGHLIGHTS = 200;
    var MAX_TAGS = 30;
    var MAX_PEOPLE = 50;

    var KIND_LABELS = {
        book: "Book",
        webSource: "Web",
        song: "Song",
        movie: "Movie",
        tvSeries: "TV Series",
        tvEpisode: "TV Episode",
        podcastSeries: "Podcast",
        podcastEpisode: "Podcast Episode"
    };

    // Which people arrays each kind carries, in the order they're shown. A role label is only
    // used where a kind carries more than one role, so the byline doesn't read as one list.
    var PEOPLE_KEYS = {
        book: [["authors"]],
        webSource: [["authors"]],
        song: [["artists"]],
        movie: [["directors", "Directed by "], ["writers", "Written by "]],
        tvSeries: [["directors", "Directed by "], ["writers", "Written by "]],
        tvEpisode: [["directors", "Directed by "], ["writers", "Written by "]],
        podcastSeries: [["hosts"]],
        podcastEpisode: [["speakers"]]
    };

    // ----- Smart App Banner -----
    // Added before the page finishes parsing so Safari sees it with the full URL as app-argument.

    var banner = document.createElement("meta");
    banner.name = "apple-itunes-app";
    function updateBanner() {
        // base64url never contains a comma, so the URL can't break the content list.
        banner.content = "app-id=" + APP_ID + ", app-argument=" + location.href;
    }
    updateBanner();
    document.head.appendChild(banner);

    // ----- Cleaning untrusted values -----

    // Control characters (keeping tab and newline) and stray carriage returns.
    var CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;

    function cleanString(value, max) {
        if (typeof value !== "string") return "";
        var s = value.replace(/\r\n?/g, "\n").replace(CONTROL, "").trim();
        if (s.length > max) s = s.slice(0, max);
        return s;
    }

    function cleanLine(value) {
        // Single-line fields: fold any line breaks into spaces.
        return cleanString(value, MAX_FIELD).replace(/\s+/g, " ");
    }

    function cleanURL(value, httpsOnly) {
        if (typeof value !== "string" || value.length > 4000) return null;
        var url;
        try { url = new URL(value.trim()); } catch (e) { return null; }
        if (url.protocol === "https:") return url.href;
        if (url.protocol === "http:" && !httpsOnly) return url.href;
        return null;
    }

    function isObject(value) {
        return value !== null && typeof value === "object" && !Array.isArray(value);
    }

    function isIndex(value, length) {
        return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < length;
    }

    function positiveInt(value) {
        return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;
    }

    function personName(person) {
        if (!isObject(person)) return "";
        return [cleanLine(person.firstName), cleanLine(person.lastName)].filter(Boolean).join(" ");
    }

    // Returns one byline part per role, e.g. ["Directed by Victor Fleming", "Written by …"].
    function people(source) {
        var roles = PEOPLE_KEYS[source.kind] || [];
        var parts = [];
        roles.forEach(function (role) {
            var list = source[role[0]];
            if (!Array.isArray(list)) return;
            var names = [];
            list.slice(0, MAX_PEOPLE).forEach(function (person) {
                var name = personName(person);
                if (name && names.indexOf(name) === -1) names.push(name);
            });
            if (names.length) parts.push((role[1] || "") + joinNames(names));
        });
        return parts;
    }

    function joinNames(names) {
        if (names.length <= 1) return names.join("");
        if (names.length === 2) return names[0] + " and " + names[1];
        return names.slice(0, -1).join(", ") + ", and " + names[names.length - 1];
    }

    function episodeLabel(source) {
        var season = positiveInt(source.season);
        var episode = positiveInt(source.episodeNumber);
        if (season && episode) return "S" + season + " E" + episode;
        if (episode) return "Episode " + episode;
        return "";
    }

    // Only an https cover URL is shown; image bytes are never in a link.
    function coverURL(object) {
        return isObject(object) && isObject(object.cover) ? cleanURL(object.cover.url, true) : null;
    }

    // Turns one raw source into what the page shows. Unknown kinds keep their title but no label.
    // Only top-level sources carry `kind`. A nested album, series or show is typed by its field
    // name, so any `kind` inside one is never read.
    function describeSource(raw) {
        if (!isObject(raw)) return null;
        var kind = typeof raw.kind === "string" && KIND_LABELS.hasOwnProperty(raw.kind) ? raw.kind : null;
        var title = cleanLine(kind === "webSource" ? raw.name : raw.title) || cleanLine(raw.title) || cleanLine(raw.name);

        var parent = "";
        var link = null;
        if (kind === "tvEpisode" && isObject(raw.series)) parent = cleanLine(raw.series.title);
        if (kind === "podcastEpisode" && isObject(raw.show)) parent = cleanLine(raw.show.title);
        if (kind === "webSource" && isObject(raw.host)) parent = cleanLine(raw.host.name);

        if (kind === "podcastSeries") link = cleanURL(raw.websiteURL);
        else if (kind === "webSource" || kind === "song" || kind === "movie" || kind === "tvSeries") link = cleanURL(raw.url);

        // The source's own cover first; episodes and songs often have none and borrow the parent's.
        var cover = coverURL(raw);
        if (!cover) {
            if (kind === "podcastEpisode") cover = coverURL(raw.show);
            else if (kind === "tvEpisode") cover = coverURL(raw.series);
            else if (kind === "song") cover = coverURL(raw.album);
        }

        return {
            label: kind ? KIND_LABELS[kind] : "",
            title: title,
            episode: kind === "tvEpisode" || kind === "podcastEpisode" ? episodeLabel(raw) : "",
            parent: parent,
            people: kind ? people(raw) : [],
            link: link,
            cover: cover
        };
    }

    // Validates the envelope and returns { newer, highlights } or null if nothing is usable.
    function readEnvelope(data) {
        if (!isObject(data)) return null;
        var version = data.clewShare;
        if (typeof version !== "number" || !Number.isInteger(version) || version < 1) return null;
        var newer = version > SUPPORTED_VERSION || data.type !== "highlights";

        var rawSources = Array.isArray(data.sources) ? data.sources : [];
        var rawTags = Array.isArray(data.tags) ? data.tags : [];
        var rawHighlights = Array.isArray(data.highlights) ? data.highlights.slice(0, MAX_HIGHLIGHTS) : [];

        var sources = rawSources.map(describeSource);
        // Tags past the 30th are ignored, along with any highlight's index into them.
        var tags = rawTags.slice(0, MAX_TAGS).map(function (tag) {
            return isObject(tag) ? cleanLine(tag.name) : "";
        });

        var highlights = [];
        rawHighlights.forEach(function (raw) {
            if (!isObject(raw)) return;
            var text = cleanString(raw.text, MAX_TEXT);
            if (!text) return;

            var tagNames = [];
            if (Array.isArray(raw.tags)) {
                raw.tags.forEach(function (index) {
                    if (isIndex(index, tags.length) && tags[index] && tagNames.indexOf(tags[index]) === -1) {
                        tagNames.push(tags[index]);
                    }
                });
            }

            highlights.push({
                text: text,
                note: cleanString(raw.note, MAX_TEXT),
                page: cleanLine(raw.page),
                link: cleanURL(raw.link),
                source: isIndex(raw.source, sources.length) ? sources[raw.source] : null,
                tags: tagNames
            });
        });

        return { newer: newer, highlights: highlights };
    }

    // ----- Decoding the fragment -----

    function base64urlToBytes(payload) {
        if (!/^[A-Za-z0-9_-]+$/.test(payload) || payload.length % 4 === 1) throw new Error("not base64url");
        var b64 = payload.replace(/-/g, "+").replace(/_/g, "/");
        while (b64.length % 4) b64 += "=";
        var binary = atob(b64);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }

    // Inflates with the browser's own raw-DEFLATE decoder, stopping past the size cap so a tiny
    // link can't expand into something huge.
    async function inflateRaw(bytes) {
        var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        var reader = stream.getReader();
        var chunks = [];
        var total = 0;
        for (;;) {
            var step = await reader.read();
            if (step.done) break;
            total += step.value.length;
            if (total > MAX_DECODED_BYTES) {
                reader.cancel();
                throw new Error("payload too large");
            }
            chunks.push(step.value);
        }
        var out = new Uint8Array(total);
        var offset = 0;
        chunks.forEach(function (chunk) { out.set(chunk, offset); offset += chunk.length; });
        return new TextDecoder("utf-8", { fatal: true }).decode(out);
    }

    async function decodePayload(payload) {
        return JSON.parse(await inflateRaw(base64urlToBytes(payload)));
    }

    // ----- Rendering -----

    function el(tag, className, text) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return node;
    }

    function externalLink(href, text) {
        var a = el("a", null, text);
        a.href = href;
        a.target = "_blank";
        a.rel = "noopener noreferrer nofollow";
        return a;
    }

    function renderSource(highlight) {
        var source = highlight.source;
        var hasSource = source && (source.title || source.parent || source.people.length);
        if (!hasSource && !highlight.page) return null;

        var wrap = el("div", "shared-source");

        if (hasSource && source.cover) {
            var img = el("img", "shared-cover");
            img.alt = "";
            img.loading = "lazy";
            img.referrerPolicy = "no-referrer";
            img.addEventListener("error", function () { img.remove(); });
            img.src = source.cover;
            wrap.appendChild(img);
        }

        var lines = el("div", "shared-source-text");
        if (hasSource && source.label) lines.appendChild(el("p", "shared-kind", source.label));

        if (hasSource && source.title) {
            var titleLine = el("p", "shared-title");
            var cite = el("cite");
            var href = highlight.link || source.link;
            if (href) cite.appendChild(externalLink(href, source.title));
            else cite.textContent = source.title;
            titleLine.appendChild(cite);
            lines.appendChild(titleLine);
        }

        var details = [];
        if (hasSource) {
            if (source.episode) details.push(source.episode);
            if (source.parent) details.push(source.parent);
            source.people.forEach(function (part) { details.push(part); });
        }
        if (highlight.page) details.push("Page " + highlight.page);
        if (details.length) lines.appendChild(el("p", "shared-byline", details.join(" · ")));

        wrap.appendChild(lines);
        return wrap;
    }

    function renderHighlight(highlight) {
        var item = el("li", "ios-card shared-highlight");

        item.appendChild(el("blockquote", "shared-quote", highlight.text));

        var source = renderSource(highlight);
        if (source) item.appendChild(source);
        else if (highlight.link) {
            var linkLine = el("p", "shared-byline");
            linkLine.appendChild(externalLink(highlight.link, "Open the original"));
            item.appendChild(linkLine);
        }

        if (highlight.note) {
            var note = el("div", "shared-note");
            note.appendChild(el("p", "shared-note-label", "Note"));
            note.appendChild(el("p", "shared-note-text", highlight.note));
            item.appendChild(note);
        }

        if (highlight.tags.length) {
            var tags = el("ul", "shared-tags");
            tags.setAttribute("aria-label", "Tags");
            highlight.tags.forEach(function (name) { tags.appendChild(el("li", "shared-tag", name)); });
            item.appendChild(tags);
        }

        return item;
    }

    function showStatus(text) {
        var status = document.getElementById("share-status");
        status.textContent = text;
        status.hidden = !text;
    }

    function showBroken(message) {
        document.title = "This link looks broken";
        document.getElementById("share-heading").textContent = "This link looks broken";
        showStatus(message);
        document.getElementById("share-lede").hidden = true;
        document.getElementById("open-in-clew").hidden = true;
    }

    var BROKEN = "The highlight in this link couldn't be read. It may have been cut off when it was copied. Ask whoever sent it to share it again.";

    var renderCount = 0;

    async function render() {
        var run = ++renderCount;
        var list = document.getElementById("shared-list");
        var openInClew = document.getElementById("open-in-clew");
        list.replaceChildren();
        showStatus("");
        document.getElementById("share-lede").hidden = false;
        updateBanner();

        var payload = location.hash.replace(/^#/, "").replace(/\s+/g, "");
        if (!payload) return showBroken(BROKEN);

        if (typeof DecompressionStream !== "function") {
            return showBroken("This browser can't open shared highlights. Try Safari on iOS 16.4 or later, or open the link on a device with Clew.");
        }

        var envelope;
        try {
            envelope = readEnvelope(await decodePayload(payload));
        } catch (e) {
            envelope = null;
        }
        if (run !== renderCount) return; // a newer fragment arrived while this one was decoding
        if (!envelope) return showBroken(BROKEN);

        if (envelope.highlights.length === 0 && !envelope.newer) return showBroken(BROKEN);

        openInClew.href = "clewapp://sharedHighlight#" + payload;
        openInClew.hidden = false;

        var count = envelope.highlights.length;
        var heading = count > 1 ? count + " highlights shared from Clew" : "A highlight shared from Clew";
        document.title = heading;
        document.getElementById("share-heading").textContent = heading;

        if (envelope.newer) {
            showStatus(count
                ? "This was shared from a newer version of Clew, so some of it may be missing here. Update Clew to add it."
                : "This was shared from a newer version of Clew. Update Clew to open it.");
        }

        envelope.highlights.forEach(function (highlight) { list.appendChild(renderHighlight(highlight)); });
    }

    function start() { render(); }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
    else start();

    // Following one shared link from another in the same tab only changes the fragment.
    window.addEventListener("hashchange", start);
})();
