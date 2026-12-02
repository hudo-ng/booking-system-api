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
        entry.content.length > 1000
      ) {
        return res.status(400).json({ message: "Chat history is invalid" });
      }
      history.push({ role: entry.role, content: entry.content });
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
      "Do not invent or calculate a price. The app calculates the final estimate from the employee's selected style, complexity, placement, and size.",
      "Do not claim that a quote is final until the app displays its estimate.",
    ]
      .filter(Boolean)
      .join("\n");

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
          { role: "user", content: body.message.trim() },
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
