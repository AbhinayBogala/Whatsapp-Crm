"use client";

import { useCallback, useState } from "react";
import {
  Download,
  FileText,
  ImageOff,
  Loader2,
  Maximize2,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { Message } from "@/types";
import { downloadMediaMessage } from "@/lib/media/download";
import { shouldDownloadDocumentClick } from "@/lib/media/document-click";
import { useMediaBlobUrl } from "@/hooks/use-media-blob-url";

/**
 * The media renderers behind `<MessageBubble>`'s image / video / audio /
 * document cases. Split out of message-bubble.tsx so that file stays a
 * thin content switch — everything here is about the two affordances
 * issue #373 asked for: open it full-size, and save it.
 *
 * Both are less trivial than they look, because the two flavours of
 * `media_url` behave differently in the browser. See
 * `@/lib/media/blob-cache` for the proxy-vs-bucket split and
 * `@/lib/media/download` for why `<a download>` alone isn't enough.
 */

type Translator = ReturnType<typeof useTranslations>;

/** Inline media size cap, shared so the four bubbles can't drift apart. */
const MEDIA_BOX = "max-h-64 max-w-60";
/** The cap in pixels: max-w-60 / max-h-64. */
const MAX_W = 240;
const MAX_H = 256;
/** Stickers get a fixed square, like WhatsApp. */
const STICKER_PX = 160;

/**
 * Stickers arrive as images; WhatsApp sends them as WebP and photos as
 * JPEG, so a WebP image without a caption is treated as a sticker.
 */
export function isStickerMessage(message: Message): boolean {
  return (
    message.content_type === "image" &&
    (message.media_type ?? "").toLowerCase() === "image/webp" &&
    !message.content_text
  );
}

// The size each photo was shown at, so the next time the chat opens the
// space is reserved before the image loads and nothing moves.
const SIZES_KEY = "devilx:media-sizes";
const MAX_REMEMBERED = 400;
let sizes: Record<string, [number, number]> | null = null;

function rememberedSizes(): Record<string, [number, number]> {
  if (sizes) return sizes;
  try {
    sizes = JSON.parse(localStorage.getItem(SIZES_KEY) ?? "{}") ?? {};
  } catch {
    sizes = {};
  }
  return sizes!;
}

function rememberSize(id: string, w: number, h: number): void {
  const all = rememberedSizes();
  const prev = all[id];
  if (prev && prev[0] === w && prev[1] === h) return;
  delete all[id];
  all[id] = [w, h];
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_REMEMBERED))) delete all[k];
  try {
    localStorage.setItem(SIZES_KEY, JSON.stringify(all));
  } catch {
    // Storage full or blocked: the size is still kept for this visit.
  }
}

/** A photo's on-screen size, capped like MEDIA_BOX. */
function fitted(naturalW: number, naturalH: number): [number, number] {
  const scale = Math.min(1, MAX_W / naturalW, MAX_H / naturalH);
  return [Math.max(1, Math.round(naturalW * scale)), Math.max(1, Math.round(naturalH * scale))];
}

export function MediaUnavailable({
  label,
  t,
}: {
  label: string;
  t: Translator;
}) {
  return (
    <div className="flex items-center gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <ImageOff className="h-4 w-4 shrink-0 text-muted-foreground" />
      <span>{t("unavailable", { label })}</span>
    </div>
  );
}

/**
 * Kicks off a download and reports failure as a toast. Kept as a hook so
 * each bubble owns its own in-flight state — a slow 16 MB video shouldn't
 * put a spinner on every other attachment in the thread.
 */
function useMediaDownload(message: Message, t: Translator) {
  const [downloading, setDownloading] = useState(false);

  const download = useCallback(async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      await downloadMediaMessage(message);
    } catch {
      toast.error(t("downloadFailed"));
    } finally {
      setDownloading(false);
    }
  }, [downloading, message, t]);

  return { downloading, download };
}

function MediaActionButton({
  icon: Icon,
  label,
  onClick,
  busy = false,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-label={label}
      title={label}
      // Own surface rather than inheriting the bubble's, so the same button
      // reads on the muted inbound fill, the primary outbound fill, and on
      // top of an arbitrary photo.
      className="flex h-7 w-7 items-center justify-center rounded-full border border-border/60 bg-background/85 text-foreground shadow-sm backdrop-blur-sm transition-colors hover:bg-background disabled:opacity-60"
    >
      {busy ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <Icon className="h-3.5 w-3.5" />
      )}
    </button>
  );
}

function MediaPlaceholder({
  children,
  size,
}: {
  children: React.ReactNode;
  /** Exact size to hold, when the final size is known. */
  size?: [number, number];
}) {
  return (
    <div
      className={cn("flex items-center justify-center rounded-lg bg-muted", !size && "h-40 w-60")}
      style={size ? { width: size[0], height: size[1] } : undefined}
    >
      {children}
    </div>
  );
}

export function MediaImageBubble({
  message,
  onOpen,
  t,
}: {
  message: Message;
  /** Opens the thread's lightbox on this message. Omitted ⇒ not clickable. */
  onOpen?: () => void;
  t: Translator;
}) {
  const { src, status } = useMediaBlobUrl(message.media_url);
  // The fetch can succeed and the bytes still not be a decodable image.
  const [broken, setBroken] = useState(false);
  const { downloading, download } = useMediaDownload(message, t);
  const sticker = isStickerMessage(message);
  // Known size: a sticker's fixed square, or what this photo was shown
  // at last time. The box keeps that size from first paint to loaded.
  const [size, setSize] = useState<[number, number] | undefined>(() =>
    sticker ? [STICKER_PX, STICKER_PX] : rememberedSizes()[message.id],
  );

  if (status === "error" || broken) {
    return (
      <MediaPlaceholder size={size}>
        <ImageOff className="h-8 w-8 text-muted-foreground" />
      </MediaPlaceholder>
    );
  }

  if (status !== "ready" || !src) {
    return (
      <MediaPlaceholder size={size}>
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </MediaPlaceholder>
    );
  }

  const image = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={t("imageAlt")}
      className={cn(size ? "block" : MEDIA_BOX, "rounded-lg object-contain")}
      style={size ? { width: size[0], height: size[1] } : undefined}
      onLoad={(e) => {
        if (sticker) return;
        const img = e.currentTarget;
        if (!img.naturalWidth || !img.naturalHeight) return;
        const next = fitted(img.naturalWidth, img.naturalHeight);
        rememberSize(message.id, next[0], next[1]);
        if (!size || size[0] !== next[0] || size[1] !== next[1]) setSize(next);
      }}
      onError={() => setBroken(true)}
    />
  );

  return (
    <div className="group/media relative w-fit">
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={t("viewImage")}
          className="block cursor-zoom-in rounded-lg outline-none ring-offset-2 ring-offset-transparent focus-visible:ring-2 focus-visible:ring-ring"
        >
          {image}
        </button>
      ) : (
        image
      )}
      {/* Hover-only: on touch there is no hover, but tapping the image opens
          the viewer, which carries a full-size Download button. */}
      <div className="absolute bottom-2 right-2 opacity-0 transition-opacity group-hover/media:opacity-100 group-focus-within/media:opacity-100">
        <MediaActionButton
          icon={Download}
          label={t("download")}
          onClick={download}
          busy={downloading}
        />
      </div>
    </div>
  );
}

export function MediaVideoBubble({
  message,
  onOpen,
  t,
}: {
  message: Message;
  onOpen?: () => void;
  t: Translator;
}) {
  const { downloading, download } = useMediaDownload(message, t);

  return (
    <div className="relative w-fit">
      {/* Plain URL, not a blob: the element should stream rather than wait
          for up to 16 MB to land. */}
      <video
        src={message.media_url}
        controls
        preload="metadata"
        className={cn(MEDIA_BOX, "rounded-lg")}
      />
      {/* Top-right, clear of the native controls — and always visible, since
          expanding is the only way to watch a clip capped at 15rem wide and
          a touch device gets no hover. */}
      <div className="absolute right-2 top-2 flex gap-1">
        {onOpen && (
          <MediaActionButton
            icon={Maximize2}
            label={t("expandVideo")}
            onClick={onOpen}
          />
        )}
        <MediaActionButton
          icon={Download}
          label={t("download")}
          onClick={download}
          busy={downloading}
        />
      </div>
    </div>
  );
}

export function MediaAudioBubble({
  message,
  t,
}: {
  message: Message;
  t: Translator;
}) {
  const { downloading, download } = useMediaDownload(message, t);

  return (
    <div className="flex items-center gap-2">
      <audio src={message.media_url} controls className="max-w-60" />
      <MediaActionButton
        icon={Download}
        label={t("download")}
        onClick={download}
        busy={downloading}
      />
    </div>
  );
}

export function MediaDocumentBubble({
  message,
  t,
}: {
  message: Message;
  t: Translator;
}) {
  const { downloading, download } = useMediaDownload(message, t);

  return (
    <div className="flex items-center gap-2">
      <a
        href={message.media_url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          if (!shouldDownloadDocumentClick(message.media_url, event)) return;
          event.preventDefault();
          void download();
        }}
        aria-busy={downloading || undefined}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm hover:bg-muted"
      >
        <FileText className="h-5 w-5 shrink-0 text-muted-foreground" />
        <span className="truncate">{message.content_text || t("document")}</span>
      </a>
      <MediaActionButton
        icon={Download}
        label={t("download")}
        onClick={download}
        busy={downloading}
      />
    </div>
  );
}
