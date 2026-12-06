import type { CopySource, RankedCandidate } from "../domain/copy-cataloguing.ts";
import type { DraftFieldMeta, ImprintDraftForm } from "../domain/imprint.ts";
import type { SourceSearchOutcome } from "../services/sru.ts";
import { csrfField, Layout } from "./layout.tsx";

export type SelectOption = { code: string; label: string };

export type AddRecordProps = {
  csrf: string;
  path: string;
  staffEmail?: string;
  isAdmin?: boolean;
  query: string;
  authorQuery?: string;
  yearQuery?: string;
  searched: boolean;
  outcomes: SourceSearchOutcome[];
  candidates: RankedCandidate[];
  searchError?: string;
  photoError?: string;
  photoMatchedCatalog?: boolean;
  draft?: ImprintDraftForm | null;
  visionStatus: {
    configured: boolean;
    capReached: boolean;
    spentNzd: number;
    capNzd: number;
    model: string;
  };
  nextBarcode: string;
  branches: SelectOption[];
  defaultBranch: string;
  itemTypes: SelectOption[];
  collections: SelectOption[];
  blankValues?: Record<string, string>;
  blankError?: string;
};

export function SourceStatusStrip(props: { outcomes: SourceSearchOutcome[] }) {
  if (props.outcomes.length === 0) return null;
  return (
    <ul class="copy-sources-bar" id="copy-source-status">
      {props.outcomes.map((outcome) => (
        <li class={outcome.ok ? "source-chip" : outcome.timedOut ? "source-chip warning" : "source-chip critical"}>
          <span class={outcome.ok ? "status good" : outcome.timedOut ? "status warning" : "status critical"}>
            {outcome.source.name}
          </span>
          <span class="call">
            {outcome.ok
              ? `${outcome.hits.length} hit${outcome.hits.length === 1 ? "" : "s"} · ${outcome.elapsedMs} ms`
              : outcome.error || "Failed"}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function CandidateList(props: {
  csrf: string;
  candidates: RankedCandidate[];
  outcomes: SourceSearchOutcome[];
  searched: boolean;
}) {
  if (!props.searched) return null;
  return (
    <>
      <SourceStatusStrip outcomes={props.outcomes} />
      {props.candidates.length === 0 ? (
        <p class="empty">No matching records were found in the enabled catalogues. Photograph the book or start from a blank record below.</p>
      ) : (
        <ul class="hits copy-candidates">
          {props.candidates.map((candidate) => (
            <li class="copy-candidate">
              <div class="candidate-main">
                <p class="title">{candidate.title}</p>
                <p class="muted">
                  {[candidate.author, candidate.publisher, candidate.pubYear, candidate.edition]
                    .filter(Boolean)
                    .join(" · ") || "No author or imprint details"}
                </p>
                <p class="quality-markers">
                  {candidate.sources.map((src) => (
                    <span class="quality-tag source-tag">{src.code || src.name}</span>
                  ))}
                  {candidate.quality.hasLcCallNumber ? (
                    <span class="quality-tag good">
                      LC {candidate.callNumber || "050/090"}
                    </span>
                  ) : null}
                  {candidate.quality.hasSubjects ? <span class="quality-tag">Subjects (6XX)</span> : null}
                  <span class="call">{candidate.quality.fieldCount} fields</span>
                </p>
                <details class="fold marc-preview">
                  <summary>Show MARC</summary>
                  <pre class="call" role="region" aria-label={`MARC record for ${candidate.title}`} tabindex={0}>
                    <code>{candidate.marcText}</code>
                  </pre>
                </details>
              </div>
              <form class="stack candidate-import" method="post" action="/staff/copy">
                {csrfField(props.csrf)}
                <input type="hidden" name="marc" value={JSON.stringify(candidate.marc)} />
                <input type="hidden" name="sourceCode" value={candidate.primarySource.code} />
                <input type="hidden" name="sourceName" value={candidate.primarySource.name} />
                <input type="hidden" name="after" value="copy" />
                <button class="btn primary" type="submit">
                  Use this record <span class="visually-hidden">{candidate.title}</span>
                </button>
                <details class="fold overlay-fold">
                  <summary>Overlay existing</summary>
                  <label class="field">
                    Record ID
                    <input class="short" name="record" inputMode="numeric" placeholder="id" />
                  </label>
                  <button class="btn secondary" type="submit">Overlay</button>
                </details>
              </form>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function AiFieldWrapper(props: {
  fieldKey: string;
  label: string;
  required?: boolean;
  meta?: DraftFieldMeta;
  children: unknown;
}) {
  const aiFilled = Boolean(props.meta?.aiFilled);
  const low = Boolean(props.meta?.lowConfidence);
  return (
    <div class={aiFilled ? (low ? "ai-field ai-filled ai-low" : "ai-field ai-filled") : "ai-field"} data-ai-field={aiFilled ? props.fieldKey : undefined}>
      <div class="ai-field-head">
        <label class="field" for={`field-${props.fieldKey}`}>
          <span>
            {props.label}
            {props.required ? <> <span class="required-note">Required</span></> : null}
          </span>
          {props.children}
        </label>
        {aiFilled ? (
          <button type="button" class="btn secondary ai-confirm-btn" data-ai-confirm={props.fieldKey}>
            Confirm <span class="visually-hidden">{props.label}</span>
          </button>
        ) : null}
      </div>
      {low && props.meta ? (
        <p class="status warning ai-warning">
          Low confidence ({Math.round(props.meta.confidence * 100)}%, {props.meta.photo.replace("_", " ")}) — check against the book
        </p>
      ) : null}
    </div>
  );
}

export function AddRecordPage(props: AddRecordProps) {
  const draft = props.draft ?? null;
  const val = (key: keyof ImprintDraftForm["values"], fallback = "") => {
    if (props.blankValues && key in props.blankValues) return props.blankValues[key] ?? "";
    if (draft) {
      const value = draft.values[key];
      return typeof value === "string" ? value : fallback;
    }
    return fallback;
  };
  const metaFor = (key: string) => draft?.meta[key];
  const openBlank = Boolean(draft || props.blankError || props.blankValues);
  const openMoreFields = Boolean(
    draft &&
      (draft.values.publisher ||
        draft.values.place ||
        draft.values.pubYear ||
        draft.values.edition ||
        draft.values.subtitle ||
        draft.values.series ||
        draft.values.subjectsText),
  );
  const openPhoto = Boolean(props.photoError || (props.searched && props.candidates.length === 0 && !draft));
  const extraMarc = draft
    ? JSON.stringify({
        note588: draft.values.note588,
        statementOfResponsibility: draft.values.statementOfResponsibility,
        contributors: draft.values.contributors,
        lccn: draft.values.lccn,
        language: draft.values.language,
      })
    : "";

  return (
    <Layout
      title="Add a record"
      staff
      csrf={props.csrf}
      path={props.path}
      staffEmail={props.staffEmail}
      isAdmin={props.isAdmin}
      kicker="Staff"
    >
      <h1>Add a record</h1>
      <p class="muted">An ISBN goes straight to a catalogue search.</p>

      <search>
        <form class="stack" action={props.path} method="get" data-copy-search-form>
          <div class="copy-search-row">
            <label class="field" for="copy-q">
              Find this book in other catalogues: ISBN, or title and author
              <span id="copy-q-hint" class="field-hint">Scan an ISBN barcode to search straight away, or enter title, author, and year for older books.</span>
              <input
                id="copy-q"
                class="medium"
                type="search"
                name="q"
                value={props.query}
                aria-describedby="copy-q-hint"
                placeholder="ISBN, LCCN, or title"
              />
            </label>
            <button
              type="button"
              class="btn secondary"
              data-desk-scan="1"
              data-scan-target="#copy-q"
              data-scan-submit="1"
            >
              Scan ISBN
            </button>
          </div>
          <div class="copy-search-extras">
            <label class="field" for="copy-author">
              Author (optional)
              <input id="copy-author" class="short" type="text" name="author" value={props.authorQuery ?? ""} />
            </label>
            <label class="field" for="copy-year">
              Year (optional)
              <input id="copy-year" class="short" type="text" name="year" value={props.yearQuery ?? ""} inputMode="numeric" />
            </label>
          </div>
          <div class="copy-search-actions">
            <button class="btn primary" type="submit">Search catalogues</button>
            <a class="btn secondary" href="#blank-record-fold" data-open-blank>Start from a blank record</a>
          </div>
        </form>
      </search>

      {props.searchError ? <p class="error" role="alert">{props.searchError}</p> : null}

      <div id="copy-results" aria-live="polite">
        <CandidateList
          csrf={props.csrf}
          candidates={props.candidates}
          outcomes={props.outcomes}
          searched={props.searched}
        />
      </div>

      {props.photoMatchedCatalog ? (
        <p class="banner good" role="status">
          Matched catalogues from your photographs — choose a record above, or review the extracted draft below.
        </p>
      ) : null}

      <details class="fold" id="photo-book-fold" open={openPhoto}>
        <summary>Photograph the book</summary>
        {props.photoError ? <p class="error" role="alert">{props.photoError}</p> : null}
        {props.visionStatus.capReached ? (
          <p class="banner" role="status">
            Photo extraction is paused because this month's cap has been reached (NZ${props.visionStatus.spentNzd.toFixed(2)} / NZ${props.visionStatus.capNzd.toFixed(2)}).
          </p>
        ) : !props.visionStatus.configured ? (
          <p class="muted">
            Photo extraction is not configured yet. Ask an administrator to set <code>VISION_API_KEY</code>.
          </p>
        ) : null}
        <form
          class="stack"
          method="post"
          action="/staff/records/extract"
          enctype="multipart/form-data"
          data-photo-extract-form
        >
          {csrfField(props.csrf)}
          <p class="field-hint">
            Take or choose up to three photos. They are resized before upload and discarded as soon as fields are extracted.
          </p>
          <div class="photo-slots">
            <label class="field" for="photo1">
              1. Title page
              <span class="field-hint">Main source for title and authors</span>
              <input id="photo1" type="file" name="photo1" accept="image/*" capture="environment" data-photo-slot="title_page" disabled={props.visionStatus.capReached || !props.visionStatus.configured} />
            </label>
            <label class="field" for="photo2">
              2. Back of the title page
              <span class="field-hint">Imprint, publisher, year, ISBN, and CIP block</span>
              <input id="photo2" type="file" name="photo2" accept="image/*" capture="environment" data-photo-slot="imprint_page" disabled={props.visionStatus.capReached || !props.visionStatus.configured} />
            </label>
            <label class="field" for="photo3">
              3. Cover or spine (optional)
              <span class="field-hint">Useful if the title page is worn or missing</span>
              <input id="photo3" type="file" name="photo3" accept="image/*" capture="environment" data-photo-slot="cover_spine" disabled={props.visionStatus.capReached || !props.visionStatus.configured} />
            </label>
          </div>
          <p class="muted" id="photo-extract-status" aria-live="polite" />
          <button
            class="btn primary"
            type="submit"
            disabled={props.visionStatus.capReached || !props.visionStatus.configured}
          >
            Extract from photos
          </button>
        </form>
      </details>

      <details class="fold" id="blank-record-fold" open={openBlank}>
        <summary>{draft ? "Review extracted draft" : "Start from a blank record"}</summary>
        {props.blankError ? <p class="error" role="alert">{props.blankError}</p> : null}
        {draft ? (
          <div class="banner">
            <p>
              Highlighted fields were extracted from your photographs. Edit any field or click Confirm before saving.
            </p>
            <button type="button" class="btn secondary" data-confirm-all>Confirm all</button>
          </div>
        ) : null}
        <form class="stack" method="post" action="/staff/records">
          {csrfField(props.csrf)}
          {draft ? <input type="hidden" name="draftSource" value="photo" /> : null}
          {extraMarc ? <input type="hidden" name="extraMarc" value={extraMarc} /> : null}

          <AiFieldWrapper fieldKey="title" label="Title" required meta={metaFor("title")}>
            <input id="field-title" class="medium" name="title" value={val("title")} required />
          </AiFieldWrapper>

          <AiFieldWrapper fieldKey="author" label="Author" meta={metaFor("author")}>
            <input id="field-author" class="medium" name="author" value={val("author")} />
          </AiFieldWrapper>

          <AiFieldWrapper fieldKey="isbn" label="ISBN" meta={metaFor("isbn")}>
            <input id="field-isbn" class="short" name="isbn" value={val("isbn")} />
          </AiFieldWrapper>

          <AiFieldWrapper fieldKey="lcClass" label="LC class" meta={metaFor("lcClass")}>
            <input id="field-lcClass" class="short" name="lcClass" value={val("lcClass")} />
          </AiFieldWrapper>

          <AiFieldWrapper fieldKey="lcCutter" label="Cutter" meta={metaFor("lcCutter")}>
            <input id="field-lcCutter" class="short" name="lcCutter" value={val("lcCutter")} />
          </AiFieldWrapper>

          <details class="fold" open={openMoreFields}>
            <summary>More fields</summary>
            <p class="field-hint">
              Publication, edition, series, and subject fields. Save the record first if you want the full MARC editor.
            </p>
            <AiFieldWrapper fieldKey="subtitle" label="Subtitle" meta={metaFor("subtitle")}>
              <input id="field-subtitle" class="medium" name="subtitle" value={val("subtitle")} />
            </AiFieldWrapper>
            <AiFieldWrapper fieldKey="publisher" label="Publisher" meta={metaFor("publisher")}>
              <input id="field-publisher" class="medium" name="publisher" value={val("publisher")} />
            </AiFieldWrapper>
            <AiFieldWrapper fieldKey="place" label="Place of publication" meta={metaFor("place")}>
              <input id="field-place" class="medium" name="place" value={val("place")} />
            </AiFieldWrapper>
            <AiFieldWrapper fieldKey="pubYear" label="Year" meta={metaFor("pubYear")}>
              <input id="field-pubYear" class="short" name="pubYear" value={val("pubYear")} />
            </AiFieldWrapper>
            <AiFieldWrapper fieldKey="edition" label="Edition" meta={metaFor("edition")}>
              <input id="field-edition" class="medium" name="edition" value={val("edition")} />
            </AiFieldWrapper>
            <AiFieldWrapper fieldKey="series" label="Series" meta={metaFor("series")}>
              <input id="field-series" class="medium" name="series" value={val("series")} />
            </AiFieldWrapper>
            <AiFieldWrapper fieldKey="seriesNumber" label="Series number" meta={metaFor("seriesNumber")}>
              <input id="field-seriesNumber" class="short" name="seriesNumber" value={val("seriesNumber")} />
            </AiFieldWrapper>
            <AiFieldWrapper fieldKey="subjectsText" label="Subjects (one per line)" meta={metaFor("subjectsText")}>
              <textarea id="field-subjectsText" class="medium" name="subjectsText" rows={3}>{val("subjectsText")}</textarea>
            </AiFieldWrapper>
            <label class="field" for="field-note">
              Note
              <input id="field-note" class="medium" name="note" value={val("note")} />
            </label>
          </details>

          <p class="label">First copy</p>
          <label class="field" for="field-barcode">
            Barcode <span class="required-note">Required</span>
            <input id="field-barcode" class="short" name="barcode" value={props.blankValues?.barcode ?? props.nextBarcode} required />
          </label>
          <label class="field" for="field-branch">
            Home branch <span class="required-note">Required</span>
            <select id="field-branch" class="medium" name="branch" required>
              {props.branches.map((option) => (
                <option value={option.code} selected={option.code === (props.blankValues?.branch ?? props.defaultBranch)}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label class="field" for="field-itemType">
            Item type
            <select id="field-itemType" class="medium" name="itemType">
              {(props.itemTypes.length ? props.itemTypes : [{ code: "BOOK", label: "Book" }]).map((option) => (
                <option value={option.code} selected={option.code === (props.blankValues?.itemType ?? "BOOK")}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {props.collections.length > 0 ? (
            <label class="field" for="field-collection">
              Collection
              <select id="field-collection" class="medium" name="collection">
                <option value="">—</option>
                {props.collections.map((option) => (
                  <option value={option.code} selected={option.code === props.blankValues?.collection}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label class="field" for="field-enumchron">
            Enumeration
            <input id="field-enumchron" class="short" name="enumchron" value={props.blankValues?.enumchron ?? ""} aria-describedby="field-enumchron-hint" />
          </label>
          <p id="field-enumchron-hint" class="field-hint">Volume or part, for multi-volume sets (e.g. v.2, Vol. 3 pt 1). Leave blank for single-volume books.</p>
          <button class="btn primary" type="submit">Save</button>
        </form>
      </details>

      <script src="/add-record.js" />
    </Layout>
  );
}

export type SourceTestOutcome = {
  sourceName: string;
  ok: boolean;
  count: number;
  elapsedMs: number;
  sampleTitle: string;
  error: string;
};

export function CopySourcesPage(props: {
  csrf: string;
  staffEmail?: string;
  isAdmin?: boolean;
  sources: CopySource[];
  editing?: CopySource | null;
  testResult?: SourceTestOutcome | null;
  flash?: string;
}) {
  const edit = props.editing ?? null;
  return (
    <Layout
      title="Catalogue sources"
      staff
      csrf={props.csrf}
      path="/staff/sources"
      staffEmail={props.staffEmail}
      isAdmin={props.isAdmin}
      flash={props.flash}
    >
      <h1>Catalogue sources</h1>
      <p class="muted">
        SRU servers searched in parallel from Add a record. Changes apply immediately and are stored in settings.
      </p>

      {props.testResult ? (
        <p class={props.testResult.ok ? "banner good" : "error"} role="status">
          {props.testResult.ok
            ? `${props.testResult.sourceName}: ${props.testResult.count} result${props.testResult.count === 1 ? "" : "s"} in ${props.testResult.elapsedMs} ms${props.testResult.sampleTitle ? ` (${props.testResult.sampleTitle})` : ""}.`
            : `${props.testResult.sourceName}: ${props.testResult.error} (${props.testResult.elapsedMs} ms).`}
        </p>
      ) : null}

      <table class="sources-table">
        <thead>
          <tr>
            <th scope="col">Order</th>
            <th scope="col">Name</th>
            <th scope="col">Code</th>
            <th scope="col">Protocol</th>
            <th scope="col">Indexes</th>
            <th scope="col">Status</th>
            <th scope="col"><span class="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {props.sources.map((source) => (
            <tr>
              <td class="call">{source.sortOrder}</td>
              <td>
                <strong>{source.name}</strong>
                <div class="call">{source.baseUrl}</div>
              </td>
              <td class="call">{source.code}</td>
              <td class="call">{source.protocol.toUpperCase()} {source.version} · {source.schema}</td>
              <td class="call">
                isbn: {source.isbnIndex}<br />
                ti: {source.titleIndex} · au: {source.authorIndex}
                {source.lccnIndex ? <><br />lccn: {source.lccnIndex}</> : null}
              </td>
              <td>{source.enabled ? "Enabled" : "Disabled"}</td>
              <td>
                <div class="source-actions">
                  <form class="inline-form" method="post" action={`/staff/sources/${encodeURIComponent(source.id)}/test`}>
                    {csrfField(props.csrf)}
                    <input type="hidden" name="isbn" value="9780140449136" />
                    <button class="btn secondary" type="submit">
                      Test <span class="visually-hidden">{source.name}</span>
                    </button>
                  </form>
                  <a class="btn secondary" href={`/staff/sources?edit=${encodeURIComponent(source.id)}#source-form`}>
                    Edit <span class="visually-hidden">{source.name}</span>
                  </a>
                  <form class="inline-form" method="post" action={`/staff/sources/${encodeURIComponent(source.id)}/delete`}>
                    {csrfField(props.csrf)}
                    <button class="btn danger" type="submit">
                      Remove <span class="visually-hidden">{source.name}</span>
                    </button>
                  </form>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p class="label" id="source-form">{edit ? `Edit ${edit.name}` : "Add a source"}</p>
      <form class="stack" method="post" action="/staff/sources">
        {csrfField(props.csrf)}
        {edit ? <input type="hidden" name="id" value={edit.id} /> : null}
        <label class="field" for="src-name">
          Name <span class="required-note">Required</span>
          <input id="src-name" class="medium" name="name" value={edit?.name ?? ""} required />
        </label>
        <label class="field" for="src-code">
          MARC organisation code
          <input id="src-code" class="short" name="code" value={edit?.code ?? ""} placeholder="e.g. DLC or NZ-WTU" />
        </label>
        <label class="field" for="src-url">
          Base URL <span class="required-note">Required</span>
          <input id="src-url" class="medium" type="url" name="baseUrl" value={edit?.baseUrl ?? ""} required />
        </label>
        <label class="field" for="src-version">
          SRU version
          <select id="src-version" class="short" name="version">
            <option value="1.1" selected={(edit?.version ?? "1.1") === "1.1"}>1.1</option>
            <option value="1.2" selected={edit?.version === "1.2"}>1.2</option>
          </select>
        </label>
        <label class="field" for="src-schema">
          Record schema <span class="required-note">Required</span>
          <input id="src-schema" class="short" name="schema" value={edit?.schema ?? "marcxml"} required />
        </label>
        <label class="field" for="src-isbn">
          ISBN CQL index <span class="required-note">Required</span>
          <input id="src-isbn" class="short" name="isbnIndex" value={edit?.isbnIndex ?? "bath.isbn"} required />
        </label>
        <label class="field" for="src-title">
          Title CQL index <span class="required-note">Required</span>
          <input id="src-title" class="short" name="titleIndex" value={edit?.titleIndex ?? "bath.title"} required />
        </label>
        <label class="field" for="src-author">
          Author CQL index <span class="required-note">Required</span>
          <input id="src-author" class="short" name="authorIndex" value={edit?.authorIndex ?? "bath.author"} required />
        </label>
        <label class="field" for="src-lccn">
          LCCN CQL index
          <input id="src-lccn" class="short" name="lccnIndex" value={edit?.lccnIndex ?? ""} />
        </label>
        <label class="field" for="src-year">
          Year CQL index
          <input id="src-year" class="short" name="yearIndex" value={edit?.yearIndex ?? ""} />
        </label>
        <label class="field" for="src-order">
          Sort order
          <input id="src-order" class="short" type="number" name="sortOrder" value={String(edit?.sortOrder ?? props.sources.length + 1)} />
        </label>
        <label class="field inline-check" for="src-enabled">
          <input id="src-enabled" type="checkbox" name="enabled" value="1" checked={edit ? edit.enabled : true} />
          Enabled
        </label>
        <div class="copy-search-actions">
          <button class="btn primary" type="submit">{edit ? "Save source" : "Add source"}</button>
          {edit ? <a class="btn secondary" href="/staff/sources">Cancel</a> : null}
        </div>
      </form>

      <form class="stack" method="post" action="/staff/sources">
        {csrfField(props.csrf)}
        <input type="hidden" name="reset" value="1" />
        <button class="btn secondary" type="submit">Reset to starting sources</button>
      </form>
    </Layout>
  );
}
