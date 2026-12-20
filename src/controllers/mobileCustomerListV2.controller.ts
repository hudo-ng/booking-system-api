import { Request, Response } from "express";
import {
  createMobileCustomerListV2Service,
  MobileCustomerListV2InputError,
} from "../services/mobileCustomerListV2.service";

// The mounting caller must authenticate and authorize an owner before calling this handler.
export function createMobileCustomerListV2Controller(
  list: ReturnType<typeof createMobileCustomerListV2Service>,
) {
  return async (req: Request, res: Response) => {
    try {
      return res.json(await list({ start_date: req.query.start_date, end_date: req.query.end_date }));
    } catch (error) {
      if (error instanceof MobileCustomerListV2InputError) {
        return res.status(400).json({ error: error.message });
      }
      console.error("V2 mobile customer list failed");
      return res.status(500).json({ error: "Internal server error" });
    }
  };
}
