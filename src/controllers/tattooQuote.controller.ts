import { Prisma, PrismaClient } from "@prisma/client";
import { Request, Response } from "express";
import { config } from "../config";

const prisma = new PrismaClient();
const SETTINGS_ID = "global";

type PriceRange = { min: number; max: number };
type QuoteLevel = { id: string; name: string };
type QuoteStyle = {
  id: string;
  name: string;
  prices: Record<string, Record<string, PriceRange>>;
};
type QuotePlacement = { id: string; name: string; isExtra: boolean };
type PlacementCategory = {
  id: string;
  name: string;
  locations: QuotePlacement[];
};
type SurchargeBand = {
  id: string;
  minSize: number;
  maxSize: number | null;
  amount: number;
};
type QuoteSettings = {
  styles: QuoteStyle[];
  levels: QuoteLevel[];
  placements: PlacementCategory[];
  surchargeBands: SurchargeBand[];
  instructions: string;
};
type ChatMessage = { role: "user" | "assistant"; content: string };
type EncodedQuoteImage = { mimeType: string; base64: string };
type PricingKey = "linear" | "linearShading" | "color";
type PricePair = [number, number];

const DEFAULT_PRICE_ROWS: Record<
  PricingKey,
  Record<string, PricePair[]>
> = {
  color: {
    easy: [
      [100, 120], [140, 180], [200, 280], [300, 340], [400, 440],
      [500, 540], [600, 640], [700, 740], [800, 840], [900, 940],
    ],
    medium: [
      [120, 140], [160, 220], [260, 320], [360, 420], [460, 550],
      [580, 650], [680, 750], [800, 850], [900, 950], [980, 1050],
    ],
    hard: [
      [140, 160], [200, 250], [300, 360], [420, 480], [520, 600],
      [620, 700], [750, 800], [850, 900], [950, 1000], [1050, 1200],
    ],
  },
  linearShading: {
    easy: [
      [100, 110], [120, 160], [180, 250], [280, 320], [380, 420],
      [480, 520], [580, 620], [680, 720], [780, 820], [880, 920],
    ],
    medium: [
      [110, 120], [140, 180], [200, 280], [300, 340], [400, 440],
      [500, 540], [600, 640], [700, 740], [800, 840], [900, 940],
    ],
    hard: [
      [120, 140], [150, 240], [260, 360], [380, 480], [520, 620],
      [620, 720], [750, 820], [850, 920], [950, 1020], [950, 1020],
    ],
  },
  linear: {
    easy: [
      [80, 100], [100, 110], [120, 150], [200, 250], [300, 350],
      [400, 450], [500, 550], [600, 650], [700, 750], [800, 850],
    ],
    medium: [
      [80, 100], [140, 160], [180, 240], [250, 320], [350, 420],
      [450, 520], [550, 620], [650, 720], [750, 820], [850, 920],
    ],
    hard: [
      [80, 100], [140, 160], [180, 240], [250, 320], [350, 420],
      [450, 520], [550, 620], [650, 720], [750, 820], [850, 920],
    ],
  },
};

const DEFAULT_LEVELS: QuoteLevel[] = [
  { id: "easy", name: "Easy" },
  { id: "medium", name: "Medium" },
  { id: "hard", name: "Hard" },
];

const makePriceTable = (
  profile: PricingKey,
): QuoteStyle["prices"] =>
  Object.fromEntries(
    Object.entries(DEFAULT_PRICE_ROWS[profile]).map(([levelId, rows]) => [
      levelId,
      Object.fromEntries(
        rows.map(([min, max], index) => [
          String(index + 1),
          { min, max },
        ]),
      ),
    ]),
  );

const DEFAULT_STYLES: QuoteStyle[] = [
  { id: "liner", name: "Liner", prices: makePriceTable("linear") },
  {
    id: "liner-shading",
    name: "Liner + Shading",
    prices: makePriceTable("linearShading"),
  },
  { id: "color", name: "Color", prices: makePriceTable("color") },
];

const DEFAULT_PLACEMENTS: PlacementCategory[] = [
  {
    id: "head-neck",
    name: "Head & Neck",
    locations: [
      { id: "face", name: "Face", isExtra: true },
      { id: "middle-neck", name: "Middle Neck", isExtra: true },
      { id: "side-back-neck", name: "Side / Back Neck", isExtra: true },
      { id: "behind-ear", name: "Behind Ear", isExtra: true },
      { id: "head", name: "Head", isExtra: true },
    ],
  },
  {
    id: "arms",
    name: "Arms",
    locations: [
      { id: "forearm-tricep-bicep", name: "Forearm / Tricep / Bicep", isExtra: false },
      { id: "shoulder", name: "Shoulder", isExtra: false },
      { id: "elbow", name: "Elbow", isExtra: true },
      { id: "hand-fingers", name: "Hand / Fingers", isExtra: true },
    ],
  },
  {
    id: "hips-buttocks",
    name: "Hips & Buttocks",
    locations: [
      { id: "front-hip", name: "Front Hip", isExtra: true },
      { id: "side-hips", name: "Side Hips", isExtra: true },
      { id: "buttocks", name: "Buttocks", isExtra: false },
    ],
  },
  {
    id: "upper-body",
    name: "Upper Body",
    locations: [
      { id: "chest-back", name: "Chest / Back", isExtra: false },
      { id: "stomach", name: "Stomach", isExtra: true },
      { id: "side-ribs", name: "Side / Ribs", isExtra: true },
      { id: "under-middle-boob", name: "Under / Middle Boob", isExtra: true },
    ],
  },
  {
    id: "sensitive",
    name: "Sensitive",
    locations: [
      { id: "inner-buttocks", name: "Inner Buttocks", isExtra: true },
      { id: "groin", name: "Groin", isExtra: true },
      { id: "underboob", name: "Underboob", isExtra: true },
    ],
  },
  {
    id: "legs",
    name: "Legs",
    locations: [
      { id: "thigh-calf", name: "Thigh / Calf", isExtra: false },
      { id: "knee-behind-knee", name: "Knee / Behind Knee", isExtra: true },
      { id: "foot", name: "Foot", isExtra: true },
    ],
  },
];

const DEFAULT_SURCHARGE_BANDS: SurchargeBand[] = [
  { id: "small", minSize: 1, maxSize: 3.5, amount: 30 },
  { id: "medium", minSize: 3.5, maxSize: 6.5, amount: 50 },
  { id: "large", minSize: 6.5, maxSize: null, amount: 100 },
];

const DEFAULT_SETTINGS: QuoteSettings = {
  styles: DEFAULT_STYLES,
  levels: DEFAULT_LEVELS,
  placements: DEFAULT_PLACEMENTS,
  surchargeBands: DEFAULT_SURCHARGE_BANDS,
  instructions: "",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseQuoteImage = (value: unknown): EncodedQuoteImage | null => {
  if (typeof value !== "string" || value.length > 4_000_000) return null;
  const match =
    /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(
      value,
    );
  return match ? { mimeType: match[1], base64: match[2] } : null;
};

const isValidId = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 80 &&
  /^[a-zA-Z0-9_-]+$/.test(value);

const parseLevels = (value: unknown): QuoteLevel[] | null => {
  if (!Array.isArray(value) || value.length === 0 || value.length > 10) {
    return null;
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  const levels: QuoteLevel[] = [];

  for (const item of value) {
    if (!isRecord(item) || !isValidId(item.id) || typeof item.name !== "string") {
      return null;
    }
    const name = item.name.trim();
    const normalizedName = name.toLowerCase();
    if (
      !name ||
      name.length > 50 ||
      ids.has(item.id) ||
      names.has(normalizedName)
    ) {
      return null;
    }
    ids.add(item.id);
    names.add(normalizedName);
    levels.push({ id: item.id, name });
  }
  return levels;
};

const parseStyles = (
  value: unknown,
  levels: QuoteLevel[],
): QuoteStyle[] | null => {
  if (!Array.isArray(value) || value.length === 0 || value.length > 30) {
    return null;
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  const styles: QuoteStyle[] = [];

  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (!isRecord(item) || typeof item.name !== "string") return null;
    const name = item.name.trim();
    const id = item.id === undefined && isValidId(item.pricingKey)
      ? `legacy-style-${index + 1}`
      : item.id;
    if (!isValidId(id) || !name || name.length > 50) return null;

    let prices: QuoteStyle["prices"];
    if (item.prices === undefined) {
      const profile = item.pricingKey;
      if (
        profile !== "linear" &&
        profile !== "linearShading" &&
        profile !== "color"
      ) {
        return null;
      }
      prices = makePriceTable(profile);
    } else {
      if (!isRecord(item.prices)) return null;
      const suppliedLevelIds = Object.keys(item.prices);
      if (
        suppliedLevelIds.length !== levels.length ||
        levels.some((level) => !suppliedLevelIds.includes(level.id))
      ) {
        return null;
      }
      prices = {};
      for (const level of levels) {
        const rows = item.prices[level.id];
        if (!isRecord(rows) || Object.keys(rows).length !== 10) return null;
        const parsedRows: Record<string, PriceRange> = {};
        for (let size = 1; size <= 10; size += 1) {
          const row = rows[String(size)];
          if (
            !isRecord(row) ||
            typeof row.min !== "number" ||
            !Number.isFinite(row.min) ||
            row.min < 0 ||
            typeof row.max !== "number" ||
            !Number.isFinite(row.max) ||
            row.max < row.min
          ) {
            return null;
          }
          parsedRows[String(size)] = { min: row.min, max: row.max };
        }
        const minStep = parsedRows["10"].min - parsedRows["9"].min;
        const maxStep = parsedRows["10"].max - parsedRows["9"].max;
        if (minStep < 0 || maxStep < minStep) return null;
        prices[level.id] = parsedRows;
      }
    }

    const normalizedName = name.toLowerCase();
    if (ids.has(id) || names.has(normalizedName)) return null;
    ids.add(id);
    names.add(normalizedName);
    styles.push({ id, name, prices });
  }
  return styles;
};

const parsePlacements = (value: unknown): PlacementCategory[] | null => {
  if (!Array.isArray(value) || value.length === 0 || value.length > 40) {
    return null;
  }
  const categoryIds = new Set<string>();
  const categoryNames = new Set<string>();
  const categories: PlacementCategory[] = [];

  for (const item of value) {
    if (
      !isRecord(item) ||
      !isValidId(item.id) ||
      typeof item.name !== "string" ||
      !Array.isArray(item.locations) ||
      item.locations.length === 0 ||
      item.locations.length > 30
    ) {
      return null;
    }
    const name = item.name.trim();
    const normalizedName = name.toLowerCase();
    if (
      !name ||
      name.length > 50 ||
      categoryIds.has(item.id) ||
      categoryNames.has(normalizedName)
    ) {
      return null;
    }
    categoryIds.add(item.id);
    categoryNames.add(normalizedName);

    const locationIds = new Set<string>();
    const locationNames = new Set<string>();
    const locations: QuotePlacement[] = [];
    for (const location of item.locations) {
      if (
        !isRecord(location) ||
        !isValidId(location.id) ||
        typeof location.name !== "string" ||
        typeof location.isExtra !== "boolean"
      ) {
        return null;
      }
      const locationName = location.name.trim();
      const normalizedLocationName = locationName.toLowerCase();
      if (
        !locationName ||
        locationName.length > 60 ||
        locationIds.has(location.id) ||
        locationNames.has(normalizedLocationName)
      ) {
        return null;
      }
      locationIds.add(location.id);
      locationNames.add(normalizedLocationName);
      locations.push({
        id: location.id,
        name: locationName,
        isExtra: location.isExtra,
      });
    }
    categories.push({ id: item.id, name, locations });
  }
  return categories;
};

const parseSurchargeBands = (value: unknown): SurchargeBand[] | null => {
  if (!Array.isArray(value) || value.length > 20) return null;
  const ids = new Set<string>();
  const bands: SurchargeBand[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      !isValidId(item.id) ||
      typeof item.minSize !== "number" ||
      !Number.isFinite(item.minSize) ||
      item.minSize < 0 ||
      (item.maxSize !== null &&
        (typeof item.maxSize !== "number" ||
          !Number.isFinite(item.maxSize) ||
          item.maxSize <= item.minSize)) ||
      typeof item.amount !== "number" ||
      !Number.isFinite(item.amount) ||
      item.amount < 0 ||
      ids.has(item.id)
    ) {
      return null;
    }
    ids.add(item.id);
    bands.push({
      id: item.id,
      minSize: item.minSize,
      maxSize: item.maxSize,
      amount: item.amount,
    });
  }

  bands.sort((left, right) => left.minSize - right.minSize);
  for (let index = 1; index < bands.length; index += 1) {
    const previous = bands[index - 1];
    if (previous.maxSize === null || bands[index].minSize < previous.maxSize) {
      return null;
    }
  }
  return bands;
};

const parseQuoteSettings = (value: unknown): QuoteSettings | null => {
  if (
    !isRecord(value) ||
    typeof value.instructions !== "string" ||
    value.instructions.length > 3000
  ) {
    return null;
  }
  const levels = parseLevels(value.levels);
  if (!levels) return null;
  const styles = parseStyles(value.styles, levels);
  const placements = parsePlacements(value.placements);
  const surchargeBands = parseSurchargeBands(value.surchargeBands);
  if (!styles || !placements || !surchargeBands) return null;
  return {
    styles,
    levels,
    placements,
    surchargeBands,
    instructions: value.instructions.trim(),
  };
};

const parsePersistedSettings = (
  saved: {
    styles: Prisma.JsonValue;
    levels: Prisma.JsonValue;
    placements: Prisma.JsonValue;
    surchargeBands: Prisma.JsonValue;
    instructions: string;
  },
): QuoteSettings => {
  const levels =
    Array.isArray(saved.levels) && saved.levels.length === 0
      ? DEFAULT_LEVELS
      : parseLevels(saved.levels);
  const placements =
    Array.isArray(saved.placements) && saved.placements.length === 0
      ? DEFAULT_PLACEMENTS
      : parsePlacements(saved.placements);
  const surchargeBands = parseSurchargeBands(saved.surchargeBands);

  if (!levels || !placements || !surchargeBands) {
    throw new Error("Saved tattoo quote configuration is invalid");
  }
  const styles = parseStyles(saved.styles, levels);
  if (!styles) {
    throw new Error("Saved tattoo quote styles are invalid");
  }
  return {
    styles,
    levels,
    placements,
    surchargeBands,
    instructions: saved.instructions,
  };
};

const getSettings = async (): Promise<QuoteSettings> => {
  const saved = await prisma.tattooQuoteSettings.findUnique({
    where: { id: SETTINGS_ID },
  });
  return saved ? parsePersistedSettings(saved) : DEFAULT_SETTINGS;
};

const interpolatePrice = (
  prices: Record<string, PriceRange>,
  size: number,
  bound: keyof PriceRange,
): number | null => {
  if (size <= 1) return prices["1"]?.[bound] ?? null;
  if (size <= 10) {
    const lower = Math.floor(size);
    const upper = Math.ceil(size);
    const weight = size - lower;
    const lowerPrice = prices[String(lower)]?.[bound];
    const upperPrice = prices[String(upper)]?.[bound];
    if (lowerPrice === undefined || upperPrice === undefined) return null;
    return lowerPrice + (upperPrice - lowerPrice) * weight;
  }

  const lastPrice = prices["10"]?.[bound];
  const previousPrice = prices["9"]?.[bound];
  if (lastPrice === undefined || previousPrice === undefined) return null;
  return lastPrice + (lastPrice - previousPrice) * (size - 10);
};

const getUserId = (req: Request): string | null => {
  const userId = (req as Request & { user?: { userId?: string } }).user
    ?.userId;
  return typeof userId === "string" ? userId : null;
};

const isOwner = async (userId: string): Promise<boolean> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { isOwner: true },
  });
  return user?.isOwner === true;
};

export const getTattooQuoteSettings = async (_req: Request, res: Response) => {
  try {
    const settings = await getSettings();
    res.json(settings);
  } catch (error) {
    console.error("Failed to load tattoo quote settings:", error);
    res.status(500).json({ message: "Failed to load tattoo quote settings" });
  }
};

export const updateTattooQuoteSettings = async (
  req: Request,
  res: Response,
) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ message: "Unauthorized" });

  try {
    if (!(await isOwner(userId))) {
      return res.status(403).json({ message: "Owner access required" });
    }
  } catch (error) {
    console.error("Failed to verify tattoo quote settings owner:", error);
    return res.status(500).json({ message: "Could not verify owner access" });
  }

  const settings = parseQuoteSettings(req.body);
  if (!settings) {
    return res.status(400).json({
      message:
        "Quote settings are invalid. Check unique names, complete prices and valid 9-to-10-inch increases, placement rules, surcharge bands, and AI instructions.",
    });
  }

  try {
    const saved = await prisma.tattooQuoteSettings.upsert({
      where: { id: SETTINGS_ID },
      create: {
        id: SETTINGS_ID,
        styles: settings.styles as Prisma.InputJsonValue,
        levels: settings.levels as Prisma.InputJsonValue,
        placements: settings.placements as Prisma.InputJsonValue,
        surchargeBands: settings.surchargeBands as Prisma.InputJsonValue,
        instructions: settings.instructions,
      },
      update: {
        styles: settings.styles as Prisma.InputJsonValue,
        levels: settings.levels as Prisma.InputJsonValue,
        placements: settings.placements as Prisma.InputJsonValue,
        surchargeBands: settings.surchargeBands as Prisma.InputJsonValue,
        instructions: settings.instructions,
      },
    });
    res.json({
      styles: settings.styles,
      levels: settings.levels,
      placements: settings.placements,
      surchargeBands: settings.surchargeBands,
      instructions: saved.instructions,
      updatedAt: saved.updatedAt,
    });
  } catch (error) {
    console.error("Failed to save tattoo quote settings:", error);
    res.status(500).json({ message: "Failed to save tattoo quote settings" });
  }
};

export const chatAboutQuote = async (req: Request, res: Response) => {
  if (!config.openAiApiKey) {
    return res.status(503).json({
      message: "OpenAI is not configured. Add OPENAI_API_KEY to the API .env.",
    });
  }

  const body = isRecord(req.body) ? req.body : {};
  if (
    typeof body.message !== "string" ||
    body.message.trim().length === 0 ||
    body.message.length > 1000
  ) {
    return res
      .status(400)
      .json({ message: "Message must be between 1 and 1000 characters" });
  }

  const history: ChatMessage[] = [];
  if (body.history !== undefined) {
    if (!Array.isArray(body.history) || body.history.length > 30) {
      return res.status(400).json({ message: "Chat history is invalid" });
    }
    for (const entry of body.history) {
      if (
        !isRecord(entry) ||
        (entry.role !== "user" && entry.role !== "assistant") ||
        typeof entry.content !== "string" ||
        entry.content.length > 2000
      ) {
        return res.status(400).json({ message: "Chat history is invalid" });
      }
      history.push({ role: entry.role, content: entry.content });
    }
  }

  let image: EncodedQuoteImage | null = null;
  if (body.imageDataUrl !== undefined) {
    image = parseQuoteImage(body.imageDataUrl);
    if (!image) {
      return res.status(400).json({
        message:
          "Reference image must be a JPEG, PNG, or WebP data URL no larger than 4 MB",
      });
    }
  }

  try {
    const settings = await getSettings();
    const placementSummary = settings.placements
      .map(
        (category) =>
          `${category.name}: ${category.locations.map((location) => location.name).join(", ")}`,
      )
      .join("; ");
    const instructions = [
      "You are a helpful assistant for tattoo quote staff at a professional studio.",
      `Available tattoo styles: ${settings.styles.map((style) => style.name).join(", ")}.`,
      `Complexity levels: ${settings.levels.map((level) => level.name).join(", ")}.`,
      `Available placements: ${placementSummary}.`,
      settings.instructions
        ? `Owner-provided studio guidance: ${settings.instructions}`
        : "",
      "Answer employee questions about the quote process briefly and clearly.",
      "When a reference image is attached, inspect it and answer the user's visual question using the owner-provided studio guidance. Describe visible design features and be clear when a detail or percentage is uncertain.",
      "Follow approved owner guidance, including explicit visual rules that affect a price. This photo-review step must not estimate a price yet. Use any confirmed physical dimensions provided, and do not ask for size again.",
      "Do not claim that a quote is final; any amount produced by the estimate step is a studio estimate.",
    ]
      .filter(Boolean)
      .join("\n");
    const userContent = image
      ? [
          { type: "text", text: body.message.trim() },
          {
            type: "image_url",
            image_url: {
              url: `data:${image.mimeType};base64,${image.base64}`,
              detail: "high",
            },
          },
        ]
      : body.message.trim();

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.openAiApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.openAiModel,
        messages: [
          { role: "system", content: instructions },
          ...history.slice(-12),
          { role: "user", content: userContent },
        ],
        max_tokens: 300,
        temperature: 0.3,
      }),
    });

    if (!response.ok) {
      console.error("OpenAI tattoo quote chat failed:", response.status);
      return res
        .status(502)
        .json({ message: "The AI assistant could not respond. Please retry." });
    }

    const result = (await response.json()) as {
      choices?: { message?: { content?: string | null } }[];
    };
    const reply = result.choices?.[0]?.message?.content?.trim();
    if (!reply) {
      return res
        .status(502)
        .json({ message: "The AI assistant returned an empty reply." });
    }

    res.json({ reply });
  } catch (error) {
    console.error("Tattoo quote AI request failed:", error);
    res.status(502).json({
      message: "The AI assistant is temporarily unavailable. Please retry.",
    });
  }
};

export const estimateTattooQuote = async (req: Request, res: Response) => {
  if (!config.openAiApiKey) {
    return res.status(503).json({
      message: "OpenAI is not configured. Add OPENAI_API_KEY to the API .env.",
    });
  }

  const body = isRecord(req.body) ? req.body : {};
  if (
    !isValidId(body.styleId) ||
    !isValidId(body.levelId) ||
    !isValidId(body.categoryId) ||
    !isValidId(body.placementId) ||
    typeof body.widthInches !== "number" ||
    !Number.isFinite(body.widthInches) ||
    body.widthInches <= 0 ||
    body.widthInches > 100 ||
    typeof body.heightInches !== "number" ||
    !Number.isFinite(body.heightInches) ||
    body.heightInches <= 0 ||
    body.heightInches > 100 ||
    typeof body.visualAnalysis !== "string" ||
    body.visualAnalysis.trim().length === 0 ||
    body.visualAnalysis.length > 5000
  ) {
    return res.status(400).json({ message: "Quote estimate details are invalid" });
  }

  const history: ChatMessage[] = [];
  if (body.history !== undefined) {
    if (!Array.isArray(body.history) || body.history.length > 30) {
      return res.status(400).json({ message: "Chat history is invalid" });
    }
    for (const entry of body.history) {
      if (
        !isRecord(entry) ||
        (entry.role !== "user" && entry.role !== "assistant") ||
        typeof entry.content !== "string" ||
        entry.content.length > 2000
      ) {
        return res.status(400).json({ message: "Chat history is invalid" });
      }
      history.push({ role: entry.role, content: entry.content });
    }
  }

  try {
    const settings = await getSettings();
    const style = settings.styles.find((item) => item.id === body.styleId);
    const level = settings.levels.find((item) => item.id === body.levelId);
    const category = settings.placements.find(
      (item) => item.id === body.categoryId,
    );
    const placement = category?.locations.find(
      (item) => item.id === body.placementId,
    );
    const priceRows = style?.prices[body.levelId];
    if (!style || !level || !category || !placement || !priceRows) {
      return res.status(400).json({
        message: "The selected style, complexity, or placement is unavailable",
      });
    }

    const size = (body.widthInches + body.heightInches) / 2;
    const baseMin = interpolatePrice(priceRows, size, "min");
    const baseMax = interpolatePrice(priceRows, size, "max");
    if (baseMin === null || baseMax === null || baseMax < baseMin) {
      console.error("Tattoo quote baseline prices are invalid:", {
        styleId: style.id,
        levelId: level.id,
        size,
      });
      return res.status(500).json({ message: "Studio pricing is unavailable" });
    }
    const surchargeBand = placement.isExtra
      ? settings.surchargeBands.find(
          (band) =>
            size >= band.minSize &&
            (band.maxSize === null || size < band.maxSize),
        )
      : undefined;
    const surcharge = surchargeBand?.amount ?? 0;
    const baselineMin = baseMin + surcharge;
    const baselineMax = baseMax + surcharge;
    const systemPrompt = [
      "You are the tattoo studio's AI quote estimator. Produce a proposed studio estimate using the approved owner guidance, selected quote details, visual analysis, and saved studio pricing baseline.",
      `Approved owner guidance: ${settings.instructions || "(none)"}`,
      "Use the baseline as the starting point, then apply any relevant explicit approved owner rules, including visual conditions such as color coverage or lettering. An applicable owner rule may override the baseline. Do not invent studio rules or claim visual measurements are certain when the image does not support them.",
      "Return a concise conversational explanation of the estimate factors without writing a dollar amount in reply; the min and max fields supply the displayed price. If the owner rule or available evidence supports one exact amount, return that amount for both min and max. Otherwise return a reasonable price range consistent with the baseline and approved guidance.",
      'Return only a JSON object with exactly three fields: "reply" (string), "min" (non-negative whole-dollar number), and "max" (whole-dollar number greater than or equal to min).',
    ].join("\n");
    const estimateDetails = [
      `Selected style: ${style.name}. Selected complexity: ${level.name}. Selected placement: ${category.name} — ${placement.name}.`,
      `Confirmed physical size: ${body.widthInches} inches wide × ${body.heightInches} inches high; average dimension ${size.toFixed(2)} inches.`,
      `Saved pricing table baseline for this size: $${baselineMin.toFixed(2)}–$${baselineMax.toFixed(2)} (includes a $${surcharge.toFixed(2)} placement surcharge).`,
      `AI visual analysis of the uploaded reference: ${body.visualAnalysis.trim()}`,
      "Give the AI-supported studio estimate now. Respect the approved guidance and return the required JSON.",
    ].join("\n");

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.openAiApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.openAiModel,
        messages: [
          { role: "system", content: systemPrompt },
          ...history.slice(-12),
          { role: "user", content: estimateDetails },
        ],
        response_format: { type: "json_object" },
        max_tokens: 500,
        temperature: 0.2,
      }),
    });

    if (!response.ok) {
      console.error("OpenAI tattoo quote estimate failed:", response.status);
      return res.status(502).json({
        message: "The AI estimate could not be created. Please retry.",
      });
    }

    const result = (await response.json()) as {
      choices?: { message?: { content?: string | null } }[];
    };
    const content = result.choices?.[0]?.message?.content?.trim();
    if (!content) {
      return res
        .status(502)
        .json({ message: "The AI estimate returned an empty response." });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      console.error("OpenAI returned invalid tattoo quote estimate JSON:", error);
      return res
        .status(502)
        .json({ message: "The AI estimate returned an invalid response." });
    }
    if (
      !isRecord(parsed) ||
      typeof parsed.reply !== "string" ||
      parsed.reply.trim().length === 0 ||
      parsed.reply.length > 2000 ||
      typeof parsed.min !== "number" ||
      !Number.isFinite(parsed.min) ||
      parsed.min < 0 ||
      parsed.min > 1_000_000 ||
      typeof parsed.max !== "number" ||
      !Number.isFinite(parsed.max) ||
      parsed.max < parsed.min ||
      parsed.max > 1_000_000
    ) {
      return res
        .status(502)
        .json({ message: "The AI estimate returned invalid pricing." });
    }

    res.json({
      reply: parsed.reply.trim(),
      min: Math.round(parsed.min),
      max: Math.round(parsed.max),
    });
  } catch (error) {
    console.error("Tattoo quote estimate request failed:", error);
    res.status(502).json({
      message: "The AI estimate is temporarily unavailable. Please retry.",
    });
  }
};

export const trainTattooQuoteAssistant = async (
  req: Request,
  res: Response,
) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ message: "Unauthorized" });

  try {
    if (!(await isOwner(userId))) {
      return res.status(403).json({ message: "Owner access required" });
    }
  } catch (error) {
    console.error("Failed to verify tattoo quote training owner:", error);
    return res.status(500).json({ message: "Could not verify owner access" });
  }

  if (!config.openAiApiKey) {
    return res.status(503).json({
      message: "OpenAI is not configured. Add OPENAI_API_KEY to the API .env.",
    });
  }

  const body = isRecord(req.body) ? req.body : {};
  if (
    typeof body.message !== "string" ||
    body.message.trim().length === 0 ||
    body.message.length > 1000
  ) {
    return res
      .status(400)
      .json({ message: "Message must be between 1 and 1000 characters" });
  }

  const history: ChatMessage[] = [];
  if (body.history !== undefined) {
    if (!Array.isArray(body.history) || body.history.length > 30) {
      return res.status(400).json({ message: "Chat history is invalid" });
    }
    for (const entry of body.history) {
      if (
        !isRecord(entry) ||
        (entry.role !== "user" && entry.role !== "assistant") ||
        typeof entry.content !== "string" ||
        entry.content.length > 2000
      ) {
        return res.status(400).json({ message: "Chat history is invalid" });
      }
      history.push({ role: entry.role, content: entry.content });
    }
  }

  let image: EncodedQuoteImage | null = null;
  if (body.imageDataUrl !== undefined) {
    image = parseQuoteImage(body.imageDataUrl);
    if (!image) {
      return res.status(400).json({
        message:
          "Training image must be a JPEG, PNG, or WebP data URL no larger than 4 MB",
      });
    }
  }

  try {
    const settings = await getSettings();
    const systemPrompt = [
      "You are a conversational training assistant for the owner of a tattoo studio.",
      "Help the owner express reusable preferences for the studio's tattoo quote assistant.",
      `Current studio instructions: ${settings.instructions || "(none)"}`,
      `Available tattoo styles: ${settings.styles.map((style) => style.name).join(", ")}.`,
      `Complexity levels: ${settings.levels.map((level) => level.name).join(", ")}.`,
      "Ask a brief clarifying question when the owner's preference is ambiguous.",
      "Do not change or save quote settings or invent owner preferences.",
      "When given a tattoo image, apply the current studio instructions to visible design characteristics, explain any relevant match, and state uncertainty; do not infer physical size from the image.",
      "Return only a JSON object with exactly two fields: reply (a concise conversational response string) and proposedInstruction (a concise reusable studio instruction string, or null).",
      "Set proposedInstruction only when the owner has stated a clear, reusable preference. Ground it in the owner's explicit direction, not your assumptions.",
      "When the owner explicitly gives a price rule or visual pricing condition, preserve it accurately in proposedInstruction; do not invent amounts or thresholds, and ask for clarification when the rule is ambiguous.",
    ].join("\n");
    const userContent = image
      ? [
          { type: "text", text: body.message.trim() },
          {
            type: "image_url",
            image_url: {
              url: `data:${image.mimeType};base64,${image.base64}`,
              detail: "high",
            },
          },
        ]
      : body.message.trim();

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.openAiApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.openAiModel,
        messages: [
          { role: "system", content: systemPrompt },
          ...history.slice(-12),
          { role: "user", content: userContent },
        ],
        response_format: { type: "json_object" },
        max_tokens: 500,
        temperature: 0.3,
      }),
    });

    if (!response.ok) {
      console.error("OpenAI tattoo quote training failed:", response.status);
      return res.status(502).json({
        message: "The training assistant could not respond. Please retry.",
      });
    }

    const result = (await response.json()) as {
      choices?: { message?: { content?: string | null } }[];
    };
    const content = result.choices?.[0]?.message?.content?.trim();
    if (!content) {
      return res.status(502).json({
        message: "The training assistant returned an empty reply.",
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      console.error("OpenAI returned invalid tattoo quote training JSON:", error);
      return res.status(502).json({
        message: "The training assistant returned an invalid response.",
      });
    }
    if (
      !isRecord(parsed) ||
      typeof parsed.reply !== "string" ||
      parsed.reply.trim().length === 0 ||
      parsed.reply.length > 2000 ||
      (parsed.proposedInstruction !== null &&
        (typeof parsed.proposedInstruction !== "string" ||
          parsed.proposedInstruction.length > 1000))
    ) {
      return res.status(502).json({
        message: "The training assistant returned an invalid response.",
      });
    }

    res.json({
      reply: parsed.reply.trim(),
      proposedInstruction:
        typeof parsed.proposedInstruction === "string" &&
        parsed.proposedInstruction.trim()
          ? parsed.proposedInstruction.trim()
          : null,
    });
  } catch (error) {
    console.error("Tattoo quote training AI request failed:", error);
    res.status(502).json({
      message: "The training assistant is temporarily unavailable. Please retry.",
    });
  }
};
