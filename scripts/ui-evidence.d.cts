import type { Page } from "@playwright/test";

interface EvidencePageInfo {
  viewport: {
    innerWidth: number;
    innerHeight: number;
    clientWidth: number;
    clientHeight: number;
    visualWidth: number | null;
    visualHeight: number | null;
    devicePixelRatio: number;
  };
  document: { width: number; height: number };
}

interface EvidenceMetadataInput {
  startedAt: Date;
  capturedAt?: Date;
  revisionHash: string;
  requestedUrl: string;
  finalUrl: string;
  title: string;
  pageInfo: EvidencePageInfo;
  fullPage?: boolean;
  waitForSelector?: string | null;
  timeoutMs?: number | null;
  screenshotPath: string;
  metadataPath?: string | null;
  image: Buffer;
}

interface EvidenceMetadata {
  schemaVersion: 1;
  capturedAt: string;
  elapsedMs: number;
  sourceHash: string;
  requestedUrl: string;
  finalUrl: string;
  title: string;
  viewportCss: { width: number; height: number };
  viewport: EvidencePageInfo["viewport"];
  document: EvidencePageInfo["document"];
  fullPage: boolean;
  waitForSelector: string | null;
  timeoutMs: number | null;
  screenshot: {
    file: string;
    metadataFile: string | null;
    widthPx: number;
    heightPx: number;
    byteLength: number;
  };
}

declare const uiEvidence: {
  readonly EVIDENCE_SCHEMA_VERSION: 1;
  isLoopbackHostname(hostname: string): boolean;
  redactUrl(value: string): string;
  redactSensitiveText(message: string, urlValues: string[]): string;
  sourceHash(root?: string): string;
  inspectPage(page: Page): Promise<EvidencePageInfo>;
  assertViewport(pageInfo: EvidencePageInfo, expected: { width: number; height: number }): void;
  parsePngSize(buffer: Buffer): { width: number; height: number };
  createEvidenceMetadata(input: EvidenceMetadataInput): EvidenceMetadata;
};

export = uiEvidence;
