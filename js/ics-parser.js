// ==========================================
// LIVE RSS FEED PARSER (DJ RESERVATIONS)
// ==========================================
const RSS_FEED_URL = 'https://www.djreservations.com/RSS.axd?id=651584f5-e268-4f5f-a7df-2d5265c21a9e';

function cleanRssText(str) {
    if (!str) return "";
    return str
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/gi, "'")
        .trim();
}

function stripOnSiteText(str) {
    if (!str) return '';
    return str
        .replace(/\(On[-_ ]*Site Location:\s*([^)]*)\)/gi, '$1')
        .replace(/\bON[-_ /]*SITE\b/gi, '')
        .replace(/\bONSITE\b/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

function isOnSiteEvent(data) {
    if (!data) return false;
    const onSiteRegex = /(?:^|[\s_#(\[/,.:;!?-])(?:ON[-_ /]*SITE|ONSITE)(?:$|[\s_#)\]/,.:;!?-])/i;
    if (data.type && onSiteRegex.test(data.type)) return true;
    if (data.client && onSiteRegex.test(data.client)) return true;
    if (data.status && onSiteRegex.test(data.status)) return true;
    if (data.loc) {
        const locClean = data.loc.replace(/\(On[-_ ]*Site Location:[^)]*\)/gi, '').trim();
        if (/^(?:ON[-_ /]*SITE|ONSITE)$/i.test(locClean)) return true;
    }
    return false;
}

async function loadIcalData() {
    let xmlText = "";

    // 1. Primary Fetch: Via Google Apps Script (Bypasses CORS cleanly)
    try {
        const proxyUrl = `${scriptURL}?action=getRSS&t=${Date.now()}`;
        const res = await fetch(proxyUrl, { redirect: 'follow' });
        if (res.ok) {
            const text = await res.text();
            if (text.includes('<rss') || text.includes('<item>')) {
                xmlText = text;
            }
        }
    } catch (err) {
        console.warn("Apps Script RSS proxy failed, trying public CORS fallback...", err);
    }

    // 2. Fallback Fetch: Public CORS proxy
    if (!xmlText) {
        try {
            const fallbackUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(RSS_FEED_URL)}`;
            const res = await fetch(fallbackUrl);
            if (res.ok) {
                xmlText = await res.text();
            }
        } catch (err) {
            console.error("All RSS fetch methods failed:", err);
            return [];
        }
    }

    if (!xmlText) return [];

    // 3. Parse RSS XML into Show Objects
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlText, "text/xml");
    const items = Array.from(xmlDoc.querySelectorAll("item"));
    const events = [];

    items.forEach((item, index) => {
        const title = cleanRssText(item.querySelector("title")?.textContent || "");
        const rawDesc = item.querySelector("description")?.textContent || "";
        const cleanDesc = cleanRssText(rawDesc);
        const fullText = `${title}\n${cleanDesc}`;

        // Extract Event ID (looks for #12345 or Event ID: 12345)
        const idMatch = fullText.match(/(?:#|Event\s*ID\s*[:#]?\s*)(\d{3,7})/i);
        const id = idMatch ? String(idMatch[1]) : String(1000 + index);

        // Extract Date (supports YYYY-MM-DD or MM/DD/YYYY)
        let dateStr = "";
        const isoDateMatch = fullText.match(/(\d{4}-\d{2}-\d{2})/);
        const usDateMatch = fullText.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
        if (isoDateMatch) {
            dateStr = isoDateMatch[1];
        } else if (usDateMatch) {
            const m = usDateMatch[1].padStart(2, '0');
            const d = usDateMatch[2].padStart(2, '0');
            const y = usDateMatch[3];
            dateStr = `${y}-${m}-${d}`;
        } else {
            const pubDate = item.querySelector("pubDate")?.textContent;
            if (pubDate) {
                const parsed = new Date(pubDate);
                if (!isNaN(parsed)) dateStr = parsed.toISOString().split('T')[0];
            }
        }
        if (!dateStr) return;

        // Extract Times (Setup, Start, End)
        const setupMatch = cleanDesc.match(/Setup(?:\s*Time)?\s*[:=-]\s*([0-9:]+\s*[APMapm]{2})/i);
        const startMatch = cleanDesc.match(/(?:Event\s*)?Start(?:\s*Time)?\s*[:=-]\s*([0-9:]+\s*[APMapm]{2})/i);
        const endMatch = cleanDesc.match(/(?:Event\s*)?End(?:\s*Time)?\s*[:=-]\s*([0-9:]+\s*[APMapm]{2})/i);
        const rangeMatch = cleanDesc.match(/(\d{1,2}:\d{2}\s*[APMapm]{2})\s*(?:-|to)\s*(\d{1,2}:\d{2}\s*[APMapm]{2})/i);

        const showStart = startMatch ? startMatch[1].replace(/\s+/g, ' ').toUpperCase() : (rangeMatch ? rangeMatch[1].replace(/\s+/g, ' ').toUpperCase() : "4:00 PM");
        const end = endMatch ? endMatch[1].replace(/\s+/g, ' ').toUpperCase() : (rangeMatch ? rangeMatch[2].replace(/\s+/g, ' ').toUpperCase() : "10:00 PM");
        const setup = setupMatch ? setupMatch[1].replace(/\s+/g, ' ').toUpperCase() : showStart;

        // Extract Location / Venue Address & On-Site Area
        const locMatch = cleanDesc.match(/(?:Location|Venue|Address)\s*[:=-]\s*([^\n]+)/i);
        const rawLoc = locMatch ? locMatch[1].trim() : "Location TBD";
        const siteMatch = rawLoc.match(/\(On[-_ ]*Site Location:\s*([^)]+)\)/i)
            || cleanDesc.match(/(?:Site Name|On[-_ ]*Site Location|Room|Specific Location|Area)\s*[:=-]\s*([^\n]+)/i);
        const extractedSite = siteMatch ? siteMatch[1].trim() : "";

        // Extract Event Type & Client Name
        const typeDescMatch = cleanDesc.match(/(?:Type|Event Type)\s*[:=-]\s*([^\n]+)/i);
        let type = typeDescMatch ? typeDescMatch[1].trim() : "EVENT";
        let client = title
            .replace(/^#\d+\s*[-:]?\s*/, '')
            .replace(/^\d{1,2}\/\d{1,2}\/\d{4}\s*[-:]\s*/, '')
            .replace(/DJ Event for /gi, '')
            .trim();

        const titleParts = client.split(/\s+-\s+/);
        if (titleParts.length >= 2 && !typeDescMatch) {
            type = titleParts[0].toUpperCase();
            client = titleParts.slice(1).join(' - ').trim();
        }

        // Extract Booking Status
        let status = "BOOKED AND PAID";
        const statusDescMatch = cleanDesc.match(/(?:Status|Event Status)\s*[:=-]\s*([^\n]+)/i);
        if (statusDescMatch) {
            status = statusDescMatch[1].trim().toUpperCase();
        } else if (/CONTRACT SENT|WAITING ON PAYMENT|PENDING/i.test(fullText)) {
            status = "CONTRACT SENT - WAITING ON PAYMENT";
        } else if (/UNCONFIRMED|CANCELLED|INQUIRY/i.test(fullText)) {
            status = "UNCONFIRMED";
        }

        // Extract Client Email if present
        const emailMatch = cleanDesc.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        const client_email = emailMatch ? emailMatch[1].trim() : "";

        const eventObj = {
            id: id,
            date: dateStr,
            client: stripOnSiteText(client) || "Private Client",
            type: stripOnSiteText(type) || "EVENT",
            setup: setup,
            showStart: showStart,
            end: end,
            loc: stripOnSiteText(rawLoc.replace(/\(On[-_ ]*Site Location:[^)]*\)/gi, '')) || "Location TBD",
            site_name: stripOnSiteText(extractedSite),
            status: stripOnSiteText(status),
            client_email: client_email
        };

        if (!isOnSiteEvent(eventObj)) {
            events.push(eventObj);
        }
    });

    return events;
}
