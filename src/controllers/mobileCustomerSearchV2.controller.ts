import { Request, Response } from "express";
import {
  createMobileCustomerSearchV2Service,
  MobileCustomerSearchInputError,
} from "../services/mobileCustomerSearchV2.service";

// The mounting caller must authenticate and authorize access before this handler.
export function createMobileCustomerSearchV2Controller(
  search: ReturnType<typeof createMobileCustomerSearchV2Service>,
) {
  return async (req: Request, res: Response) => {
    try {
      const body = req.body;
      return res.json(await search(body?.query, body?.searchType));
    } catch (error) {
      if (error instanceof MobileCustomerSearchInputError) {
        return res.status(400).json({ error: error.message });
      }
      console.error("V2 mobile customer search failed");
      return res.status(500).json({ error: "Internal server error" });
    }
  };
}
