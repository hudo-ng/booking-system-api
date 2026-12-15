import { Router } from "express";
import {
  listEmployees,
  listCalendarEmployees,
  getEmployeeId,
} from "../controllers/employess.controller";

const router = Router();

router.get("/", listEmployees);
router.get("/calendar", listCalendarEmployees);
router.get("/:employeeSlug", getEmployeeId);

export default router;
