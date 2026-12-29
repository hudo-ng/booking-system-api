import { Response, Request } from "express";
import { FormBookingStatus, Prisma, PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";
import slugify from "slugify";
import { customAlphabet } from "nanoid";
import { sendSMS } from "../utils/sms";
import dayjs from "dayjs";
import axios from "axios";
import puppeteer from "puppeteer";
import { normalizeName, normalizePhone } from "../utils/utils";
import { imageKit } from "../utils/imagekit";
import { getPiercingPaymentBreakdown } from "../utils/piercingPaymentBreakdown";
import {
  buildFormBookingAppointmentWhere,
  findMatchingFormAppointment,
} from "../services/formBookingMatcher";

import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";

// 🔌 Extend dayjs with timezone capabilities
dayjs.extend(utc);
dayjs.extend(timezone);
const prisma = new PrismaClient();

export const deleteEmployee = async (req: Request, res: Response) => {
  const { userId } = (req as any).user as { userId?: string };
  if (!userId) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  // Query the current user
  const currentUser = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!currentUser) {
    return res.status(404).json({ error: "User not found" });
  }

  // Only admin or owner can delete staff
  if (!currentUser?.isOwner) {
    return res.status(403).json({ error: "You do not have permission" });
  }

  const { staff_id } = req.body;

  if (!staff_id) {
    return res.status(400).json({ error: "staff_id is required" });
  }

  try {
    const deletedEmployee = await prisma.user.update({
      where: { id: staff_id },
      data: {
        deletedAt: new Date(),
      },
      select: {
        id: true,
        name: true,
        deletedAt: true,
      },
    });

    res.json({
      message: "Employee soft-deleted successfully",
      employee: deletedEmployee,
    });
  } catch (error) {
    console.error("Failed to soft-delete employee", error);
    res.status(500).json({ message: "Failed to delete employee" });
  }
};

export const deleteDeviceToken = async (req: Request, res: Response) => {
  const { userId } = (req as any).user as { userId?: string };
  if (!userId) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  // Query the current user
  const currentUser = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!currentUser) {
    return res.status(404).json({ error: "User not found" });
  }

  // Only admin or owner can delete staff
  if (!currentUser?.isAdmin && !currentUser?.isOwner) {
    return res.status(403).json({ error: "You do not have permission" });
  }

  const { staff_id } = req.body;

  if (!staff_id) {
    return res.status(400).json({ error: "staff_id is required" });
  }

  try {
    const deletedEmployee = await prisma.user.update({
      where: { id: staff_id },
      data: {
        currentDeviceId: null,
      },
      select: {
        id: true,
        name: true,
      },
    });

    res.json({
      message: "Employee soft-deleted successfully",
      employee: deletedEmployee,
    });
  } catch (error) {
    console.error("Failed to soft-delete employee", error);
    res.status(500).json({ message: "Failed to delete employee" });
  }
};

export const getAllNotification = async (req: Request, res: Response) => {
  try {
    const { userId } = (req as any).user as { userId?: string };
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    // Fetch the requesting user to check permissions
    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!currentUser) {
      return res.status(404).json({ error: "User not found" });
    }
    const { user_id } = req.query;
    const notifications = await prisma.notification.findMany({
      where: user_id ? { created_by: String(user_id) } : {},
      orderBy: { created_at: "desc" },
      ...(user_id ? {} : { take: 30 }),
      include: {
        createdBy: {
          select: { id: true, name: true },
        },
      },
    });

    return res.json(notifications);
  } catch (err) {
    console.error("Error fetching notifications:", err);
    return res.status(500).json({ message: "Failed to fetch notifications" });
  }
};

export const getAllNotificationByAppointmentId = async (
  req: Request,
  res: Response,
) => {
  try {
    const { appointment_id } = req.query;

    if (!appointment_id || typeof appointment_id !== "string") {
      return res.status(400).json({ message: "appointment_id is required" });
    }

    const notifications = await prisma.notification.findMany({
      where: { appointment_id },
      orderBy: { created_at: "desc" },
      include: {
        createdBy: {
          select: { id: true, name: true },
        },
      },
    });

    res.json(notifications);
  } catch (err) {
    console.error("Error fetching notifications by appointment_id:", err);
    res.status(500).json({ message: "Failed to fetch notifications" });
  }
};
export const searchAllNotification = async (req: Request, res: Response) => {
  try {
    const { search } = req.query;

    if (!search || typeof search !== "string") {
      return res.status(400).json({ message: "Search parameter is required" });
    }

    const notifications = await prisma.notification.findMany({
      where: {
        OR: [
          {
            title: {
              contains: search,
              mode: "insensitive",
            },
          },
          {
            customer_name: {
              contains: search,
              mode: "insensitive",
            },
          },
          {
            description: {
              contains: search,
              mode: "insensitive",
            },
          },
        ],
      },
      orderBy: { created_at: "desc" },
      take: 30,
      include: {
        createdBy: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    res.json(notifications);
  } catch (err) {
    console.error("Error searching notifications:", err);
    res.status(500).json({ message: "Failed to search notifications" });
  }
};

export const getCleanSchedules = async (req: Request, res: Response) => {
  try {
    const { userId } = (req as any).user as { userId?: string };
    console.log("Fetching clean schedules for user:", userId);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    let schedules = await prisma.cleanSchedule.findMany({
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: [{ weekday: "asc" }, { shiftType: "asc" }],
    });

    if (schedules.length === 0) {
      const defaultSchedules = Array.from({ length: 7 * 2 }, (_, i) => ({
        weekday: i % 7,
        shiftType: i < 7 ? "day" : "night",
        userId: "",
      }));

      await prisma.cleanSchedule.createMany({ data: defaultSchedules });

      schedules = await prisma.cleanSchedule.findMany({
        include: { user: { select: { id: true, name: true, email: true } } },
        orderBy: [{ weekday: "asc" }, { shiftType: "asc" }],
      });
    }

    res.json(schedules);
  } catch (err) {
    console.error("Error loading clean schedules:", err);
    res.status(500).json({ message: "Failed to load clean schedules." });
  }
};

export const assignUserToCleanSchedule = async (
  req: Request,
  res: Response,
) => {
  const currentUser = await prisma.user.findUnique({
    where: { id: (req as any).user.userId },
    select: { isOwner: true },
  });

  if (!currentUser?.isOwner) {
    return res
      .status(403)
      .json({ message: "Only owners can assign schedules" });
  }

  let { userId, weekdays, shiftType = "day" } = req.body;
  console.log("Received schedule assignment:", req.body);

  if (!userId || weekdays === undefined) {
    return res.status(400).json({ message: "Invalid input" });
  }

  const days = Array.isArray(weekdays)
    ? weekdays.map((w: any) => Number(w))
    : [Number(weekdays)];

  const systemUser = await prisma.user.findUnique({
    where: { email: "default@system.com" },
  });
  if (!systemUser) throw new Error("System user missing! Please create one.");

  try {
    const count = await prisma.cleanSchedule.count();
    if (count < 14) {
      const defaultData = Array.from({ length: 14 }, (_, i) => ({
        weekday: i % 7,
        shiftType: i < 7 ? "day" : "night",
        userId: systemUser.id,
      }));
      await prisma.cleanSchedule.createMany({
        data: defaultData,
        skipDuplicates: true,
      });
    }

    for (const day of days) {
      await prisma.cleanSchedule.deleteMany({
        where: { weekday: day, shiftType },
      });

      await prisma.cleanSchedule.create({
        data: { weekday: day, shiftType, userId },
      });
    }

    res.json({ message: `Clean schedule (${shiftType}) updated successfully` });
  } catch (err) {
    console.error("Error assigning clean schedule:", err);
    res.status(500).json({ message: "Failed to update clean schedule" });
  }
};

export const releaseSms = async (req: Request, res: Response) => {
  try {
    const { phone, text } = req.body;

    // ✅ Validate input
    if (!phone || !text) {
      return res.status(400).json({
        message: "Phone number and text message are required.",
      });
    }

    // ✅ Send SMS using your helper
    const result = await sendSMS(phone, text);

    return res.status(200).json({
      message: "SMS sent successfully.",
      result,
    });
  } catch (error: any) {
    console.error("Error sending SMS:", error);
    return res.status(500).json({
      message: "Failed to send SMS.",
      error: error.message || error,
    });
  }
};

export const getAllMiniPhoto = async (req: Request, res: Response) => {
  try {
    const photos = await prisma.miniPhoto.findMany({
      orderBy: { created_at: "desc" },
    });
    res.json(photos);
  } catch (error) {
    console.error("Failed to fetch mini photos:", error);
    res.status(500).json({ message: "Failed to fetch mini photos" });
  }
};

// Helper function to get next available custom_id
const getNextCustomId = async (): Promise<string> => {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

  // 1. Find all existing custom_ids
  const allPhotos = await prisma.miniPhoto.findMany({
    select: { custom_id: true },
  });

  // 2. Build a set of existing custom_ids for fast lookup
  const existingIds = new Set(allPhotos.map((p) => p.custom_id));

  // 3. Start from number 1, loop until we find an unused id
  let number = 1;

  while (true) {
    for (const letter of letters) {
      const candidateId = `${letter}${number}`;
      if (!existingIds.has(candidateId)) {
        return candidateId;
      }
    }
    number++; // increment number only after trying all letters
  }
};

export const createMiniPhoto = async (req: Request, res: Response) => {
  try {
    const { photo_url, style, created_by, is_showed, category } = req.body;

    if (!photo_url || !created_by) {
      return res.status(400).json({ message: "Missing required fields" });
    }

    const newCustomId = await getNextCustomId();

    const newPhoto = await prisma.miniPhoto.create({
      data: {
        custom_id: newCustomId,
        photo_url,
        style,
        category,
        created_by,
        is_showed: is_showed ?? false,
      },
    });

    res.status(201).json(newPhoto);
  } catch (error) {
    console.error("Failed to create mini photo:", error);
    res.status(500).json({ message: "Failed to create mini photo" });
  }
};

export const updateMiniPhoto = async (req: Request, res: Response) => {
  try {
    const { id, is_showed, category, style, photo_url } = req.body;

    if (!id) return res.status(400).json({ message: "Missing id" });

    // build partial update object (only include provided fields)
    const dataToUpdate: any = {};
    if (typeof is_showed !== "undefined") dataToUpdate.is_showed = is_showed;
    if (typeof category !== "undefined") dataToUpdate.category = category;
    if (typeof style !== "undefined") dataToUpdate.style = style;
    if (typeof photo_url !== "undefined") dataToUpdate.photo_url = photo_url;

    if (Object.keys(dataToUpdate).length === 0) {
      return res.status(400).json({ message: "No fields to update" });
    }

    const updated = await prisma.miniPhoto.update({
      where: { id },
      data: dataToUpdate,
    });

    res.json(updated);
  } catch (error) {
    console.error("Failed to update mini photo:", error);
    res.status(500).json({ message: "Failed to update mini photo" });
  }
};

const getCustomerType = (
  visitCount: number,
  latestVisit?: Date,
): "new" | "normal" | "regular" | "vip" | "risk" => {
  const fourMonthsAgo = new Date();
  fourMonthsAgo.setMonth(fourMonthsAgo.getMonth() - 4);

  if (visitCount >= 10) return "vip";

  if (visitCount >= 3) return "regular";

  if (visitCount === 2) return "normal";

  if (visitCount === 1) {
    if (latestVisit && latestVisit >= fourMonthsAgo) {
      return "new";
    }

    return "risk";
  }

  return "new";
};

export const getSignInCustomers = async (req: Request, res: Response) => {
  try {
    const { userId } = (req as any).user as { userId?: string };
    const { start_date, end_date, is_customers } = req.query;

    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { isOwner: true },
    });

    if (!currentUser?.isOwner) {
      return res.json({
        success: true,
        data: [],
        array_of_form_bookings: [],
        customerTypeCounts: { new: 0, normal: 0, regular: 0, vip: 0, risk: 0 },
        summaryAnalytics: null,
      });
    }

    const whereClause: any = {};
    if (start_date && end_date) {
      whereClause.createdAt = {
        gte: new Date(start_date as string),
        lte: new Date(end_date as string),
      };
    }

    // 1. Fetch SignInCustomers and FormBookings in parallel
    const [signInCustomers, formBookings] = await Promise.all([
      prisma.signInCustomer.findMany({
        where: whereClause,
        orderBy: { createdAt: "desc" },
      }),
      is_customers === "true"
        ? Promise.resolve([])
        : prisma.formBookingRequest.findMany({
            where: whereClause,
            orderBy: { createdAt: "desc" },
          }),
    ]);

    // 2. Group Sign-In Customers into unique Customer Profiles
    const groupedCustomers = new Map<string, any>();

    for (const visit of signInCustomers) {
      const email = visit.email?.toLowerCase().trim() || "";
      const phone = normalizePhone(visit.phone);
      const key = email || phone || visit.id;

      if (!key) continue;

      let customer = groupedCustomers.get(key);

      if (!customer) {
        customer = {
          id: visit.id,
          name: visit.name,
          email: visit.email,
          phone: visit.phone,
          dob: visit.dob,
          service: visit.service,
          visits: [],
          visitCount: 0,
          totalSpent: 0,
          latestVisit: null,
          signInCustomer: visit,
        };
        groupedCustomers.set(key, customer);
      }

      customer.visits.push(visit);
      customer.visitCount++;
      customer.totalSpent += visit.spending_amount || 0;

      if (
        !customer.latestVisit ||
        visit.createdAt > customer.latestVisit.createdAt
      ) {
        customer.latestVisit = visit;
        customer.signInCustomer = visit;
      }
    }

    const customerTypeCounts = {
      new: 0,
      normal: 0,
      regular: 0,
      vip: 0,
      risk: 0,
    };

    const customers = Array.from(groupedCustomers.values())
      .map((customer) => {
        customer.visits.sort(
          (a: any, b: any) => b.createdAt.getTime() - a.createdAt.getTime(),
        );
        const type_of_customer = getCustomerType(
          customer.visitCount,
          customer.latestVisit?.createdAt,
        );
        customerTypeCounts[type_of_customer]++;

        return {
          ...customer,
          type_of_customer,
          signInCustomer:
            customer.signInCustomer || customer.latestVisit || null,
        };
      })
      .sort(
        (a, b) =>
          b.latestVisit.createdAt.getTime() - a.latestVisit.createdAt.getTime(),
      );

    if (is_customers === "true" || formBookings.length === 0) {
      return res.json({
        success: true,
        data: customers,
        customerTypeCounts,
        array_of_form_bookings: [],
        summaryAnalytics: {
          totalForms: formBookings.length,
          totalAppointments: 0,
          totalCompletedVisits: 0,
          formToApptRate: 0,
          apptToVisitRate: 0,
          overallConversionRate: 0,
          totalRevenue: 0,
          artistBreakdown: [],
        },
      });
    }

    // ----------------------------------------------------------
    // 3. Match Form Bookings -> Prospective Appointments
    // ----------------------------------------------------------
    const prospectiveAppointments = await prisma.appointment.findMany({
      where: buildFormBookingAppointmentWhere(formBookings),
      select: {
        id: true,
        email: true,
        phone: true,
        customerName: true,
        createdAt: true,
        quote_amount: true,
        deposit_amount: true,
        employee: {
          select: { id: true, name: true, colour: true },
        },
        assignedBy: {
          select: { id: true, name: true, colour: true },
        },
      },
    });

    // ----------------------------------------------------------
    // 4. Match Appointments -> Completed SignInCustomer Visits
    // ----------------------------------------------------------
    const matchedApptIds = prospectiveAppointments.map((app) => app.id);

    const completedVisits = await prisma.signInCustomer.findMany({
      where: {
        appointment_id: { in: matchedApptIds },
      },
      select: {
        id: true,
        appointment_id: true,
        spending_amount: true,
        spending_artist: true,
        createdAt: true,
      },
    });

    // Map appointment_id to completed visits
    const completedVisitMap = new Map<string, (typeof completedVisits)[0]>();
    completedVisits.forEach((visit) => {
      if (visit.appointment_id) {
        completedVisitMap.set(visit.appointment_id, visit);
      }
    });

    // ----------------------------------------------------------
    // 5. Build Booking Analytics & Assignee Maps
    // ----------------------------------------------------------
    const trackedAppointments: any[] = [];
    let totalRevenue = 0;

    const artistMap = new Map<
      string,
      {
        id: string;
        name: string;
        colour: string | null;
        assignedCount: number;
        completedCount: number;
        revenue: number;
      }
    >();
    const array_of_form_bookings = formBookings.map((booking) => {
      const matchingAppt = findMatchingFormAppointment(
        booking,
        prospectiveAppointments,
      );

      let completedVisit: (typeof completedVisits)[0] | null = null;

      if (matchingAppt) {
        trackedAppointments.push(matchingAppt);
        completedVisit = completedVisitMap.get(matchingAppt.id) || null;

        // Calculate Revenue (prefer exact spending_amount, fallback to appointment quotes/deposits)
        const apptRevenue =
          completedVisit?.spending_amount ||
          matchingAppt.quote_amount ||
          matchingAppt.deposit_amount ||
          0;

        if (completedVisit) {
          totalRevenue += apptRevenue;
        }

        // Target assigned employee (Artist who performed work) or assigner fallback
        const artist = matchingAppt.employee || matchingAppt.assignedBy;
        const artistId = artist?.id || "unassigned";
        const artistName = artist?.name || "Unassigned / Online";
        const artistColour = artist?.colour || null;

        const currentArtistStats = artistMap.get(artistId) || {
          id: artistId,
          name: artistName,
          colour: artistColour,
          assignedCount: 0,
          completedCount: 0,
          revenue: 0,
        };

        currentArtistStats.assignedCount += 1;
        if (completedVisit) {
          currentArtistStats.completedCount += 1;
          currentArtistStats.revenue += apptRevenue;
        }

        artistMap.set(artistId, currentArtistStats);
      }

      return {
        ...booking,
        hasAppointment: !!matchingAppt,
        isCompleted: !!completedVisit,
        appointmentId: matchingAppt?.id || null,
        signInCustomer: completedVisit || null,
        bookedBy: matchingAppt?.assignedBy
          ? {
              id: matchingAppt.assignedBy.id,
              name: matchingAppt.assignedBy.name,
              colour: matchingAppt.assignedBy.colour,
            }
          : matchingAppt
            ? { name: "System/Unknown" }
            : null,
        artist: matchingAppt?.employee
          ? {
              id: matchingAppt.employee.id,
              name: matchingAppt.employee.name,
              colour: matchingAppt.employee.colour,
            }
          : null,
      };
    });

    // ----------------------------------------------------------
    // 6. Aggregate Funnel Ratios & Breakdown Data
    // ----------------------------------------------------------
    const totalForms = formBookings.length;
    const totalAppointments = trackedAppointments.length;
    const totalCompletedVisits = completedVisits.length;

    const formToApptRate =
      totalForms > 0
        ? Number(((totalAppointments / totalForms) * 100).toFixed(2))
        : 0;
    const apptToVisitRate =
      totalAppointments > 0
        ? Number(((totalCompletedVisits / totalAppointments) * 100).toFixed(2))
        : 0;
    const overallConversionRate =
      totalForms > 0
        ? Number(((totalCompletedVisits / totalForms) * 100).toFixed(2))
        : 0;

    const artistBreakdown = Array.from(artistMap.values())
      .map((artist) => ({
        artistId: artist.id === "unassigned" ? null : artist.id,
        artistName: artist.name,
        artistColour: artist.colour,
        assignedCount: artist.assignedCount,
        completedCount: artist.completedCount,
        completionRate:
          artist.assignedCount > 0
            ? Number(
                ((artist.completedCount / artist.assignedCount) * 100).toFixed(
                  2,
                ),
              )
            : 0,
        shareOfTotalForms:
          totalForms > 0
            ? Number(((artist.assignedCount / totalForms) * 100).toFixed(2))
            : 0,
        revenue: Number(artist.revenue.toFixed(2)),
      }))
      .sort(
        (a, b) => b.completedCount - a.completedCount || b.revenue - a.revenue,
      );

    // ----------------------------------------------------------
    // Final Payload Output
    // ----------------------------------------------------------
    return res.json({
      success: true,
      data: customers,
      customerTypeCounts,
      array_of_form_bookings,
      summaryAnalytics: {
        totalForms,
        totalAppointments,
        totalCompletedVisits,
        formToApptRate,
        apptToVisitRate,
        overallConversionRate,
        totalRevenue: Number(totalRevenue.toFixed(2)),
        artistBreakdown,
      },
    });
  } catch (error: any) {
    console.error("Get SignInCustomers error:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
};

export const getFormBookingRequests = async (req: Request, res: Response) => {
  const { status, cursor, limit: limitParam } = req.query;

  if (
    status !== undefined &&
    (typeof status !== "string" ||
      (status !== "all" &&
        !Object.values(FormBookingStatus).includes(
          status as FormBookingStatus,
        )))
  ) {
    return res.status(400).json({ error: "Invalid form booking status" });
  }

  if (cursor !== undefined && typeof cursor !== "string") {
    return res.status(400).json({ error: "Invalid pagination cursor" });
  }

  if (limitParam !== undefined && typeof limitParam !== "string") {
    return res.status(400).json({ error: "Invalid page size" });
  }

  const parsedLimit = limitParam === undefined ? 100 : Number(limitParam);
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
    return res
      .status(400)
      .json({ error: "Page size must be a positive integer" });
  }
  const limit = Math.min(parsedLimit, 100);

  let pageCursor: { createdAt: Date; id: string } | undefined;
  if (cursor) {
    const [timestamp, id, ...extra] = Buffer.from(cursor, "base64url")
      .toString("utf8")
      .split("|");
    const createdAt = new Date(timestamp);
    if (extra.length > 0 || !id || Number.isNaN(createdAt.getTime())) {
      return res.status(400).json({ error: "Invalid pagination cursor" });
    }
    pageCursor = { createdAt, id };
  }

  const where: Prisma.FormBookingRequestWhereInput = {};
  if (status && status !== "all") {
    where.status = status as FormBookingStatus;
  }
  if (pageCursor) {
    where.OR = [
      { createdAt: { lt: pageCursor.createdAt } },
      { createdAt: pageCursor.createdAt, id: { lt: pageCursor.id } },
    ];
  }

  try {
    const rows = await prisma.formBookingRequest.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const data = hasMore ? rows.slice(0, limit) : rows;
    const historyActorIds = new Set<string>();
    data.forEach((booking) => {
      if (!Array.isArray(booking.history)) return;
      booking.history.forEach((entry) => {
        if (
          entry &&
          typeof entry === "object" &&
          !Array.isArray(entry) &&
          typeof entry.changedByUserId === "string" &&
          entry.changedByUserId !== "system"
        ) {
          historyActorIds.add(entry.changedByUserId);
        }
      });
    });
    const historyActors = historyActorIds.size
      ? await prisma.user.findMany({
          where: { id: { in: Array.from(historyActorIds) } },
          select: { id: true, name: true },
        })
      : [];
    const historyActorNames = new Map(
      historyActors.map((actor) => [actor.id, actor.name]),
    );
    const dataWithActorNames = data.map((booking) => ({
      ...booking,
      history: Array.isArray(booking.history)
        ? booking.history.map((entry) => {
            if (
              !entry ||
              typeof entry !== "object" ||
              Array.isArray(entry) ||
              typeof entry.changedByUserId !== "string"
            ) {
              return entry;
            }

            return {
              ...entry,
              changedByName:
                entry.changedByName ??
                (entry.changedByUserId === "system"
                  ? "System"
                  : historyActorNames.get(entry.changedByUserId) ??
                    "Former or unknown user"),
            };
          })
        : booking.history,
    }));
    const last = data[data.length - 1];
    const nextCursor =
      hasMore && last
        ? Buffer.from(`${last.createdAt.toISOString()}|${last.id}`).toString(
            "base64url",
          )
        : null;

    return res.json({ data: dataWithActorNames, nextCursor });
  } catch (error) {
    console.error("Get form booking requests error:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
};

export const getNewFormBookingCount = async (_req: Request, res: Response) => {
  try {
    const groupedCounts = await prisma.formBookingRequest.groupBy({
      by: ["status"],
      _count: { _all: true },
    });
    const counts: Record<FormBookingStatus, number> = {
      new: 0,
      pending: 0,
      booked: 0,
      maybe: 0,
      refused: 0,
    };
    groupedCounts.forEach(({ status, _count }) => {
      counts[status] = _count._all;
    });

    return res.json({ count: counts.new, counts });
  } catch (error) {
    console.error("Get new form booking count error:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
};

export const updateFormBookingRequestStatus = async (
  req: Request,
  res: Response,
) => {
  const { id } = req.params;
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({ error: "Request body must be an object" });
  }
  const body = req.body as { status?: unknown; note?: unknown };

  if (!id) {
    return res.status(400).json({ error: "Form booking ID is required" });
  }
  if (
    typeof body?.status !== "string" ||
    !Object.values(FormBookingStatus).includes(
      body.status as FormBookingStatus,
    )
  ) {
    return res.status(400).json({ error: "Invalid form booking status" });
  }

  const status = body.status as FormBookingStatus;
  const { userId } = (req as any).user as { userId?: string };
  const noteProvided = Object.prototype.hasOwnProperty.call(body, "note");
  if (noteProvided && body.note !== null && typeof body.note !== "string") {
    return res.status(400).json({ error: "Note must be text" });
  }

  const note =
    typeof body.note === "string"
      ? body.note.trim()
      : body.note === null
        ? null
        : undefined;
  if (
    ["booked", "maybe", "refused"].includes(status) &&
    (!noteProvided || !note)
  ) {
    return res.status(400).json({
      error: "A note is required for booked, maybe, or refused statuses",
    });
  }

  try {
    const data = await prisma.$transaction(async (transaction) => {
      const current = await transaction.formBookingRequest.findUnique({
        where: { id },
      });
      if (!current) return null;
      if (current.status === status && !noteProvided) return current;

      const updateData: Prisma.FormBookingRequestUpdateInput = {};
      if (current.status !== status) {
        const history = Array.isArray(current.history) ? current.history : [];
        const actor = userId
          ? await transaction.user.findUnique({
              where: { id: userId },
              select: { name: true },
            })
          : null;
        updateData.status = status;
        updateData.history = [
          ...history,
          {
            from: current.status,
            to: status,
            changedAt: new Date().toISOString(),
            changedByUserId: userId ?? "unknown",
            changedByName: actor?.name ?? "Unknown user",
            note: note ?? null,
          },
        ];
      }
      if (noteProvided) updateData.note = note;

      return transaction.formBookingRequest.update({
        where: { id },
        data: updateData,
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (!data) {
      return res.status(404).json({ error: "Form booking request not found" });
    }
    return res.json({ data });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2034"
    ) {
      return res.status(409).json({
        error: "Form booking status changed concurrently; reload and try again",
      });
    }
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2025"
    ) {
      return res.status(404).json({ error: "Form booking request not found" });
    }
    console.error("Update form booking status error:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
};

export const getListOfBookedAppointmentsByFormId = async (
  req: Request,
  res: Response,
) => {
  try {
    const { userId } = (req as any).user as { userId?: string };
    const { id } = req.query as { id?: string };

    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    if (!id) {
      return res
        .status(400)
        .json({ error: "Booking ID is required (?id=...)" });
    }

    const booking = await prisma.formBookingRequest.findUnique({
      where: { id: id },
    });

    if (!booking) {
      return res.status(404).json({ error: "Form booking request not found" });
    }

    const bookingEmail = booking.email?.toLowerCase().trim() || "";
    const bookingPhoneCleaned = normalizePhone(booking.phone);
    const bookingNameCleaned = normalizeName(booking.name);

    // Completely aligned DB pre-sweep conditions mirroring the pipeline
    const matchConditions: any[] = [];

    if (booking.email) {
      matchConditions.push({ email: booking.email });
    }
    if (booking.phone) {
      matchConditions.push({ phone: booking.phone });
    }
    if (booking.name) {
      matchConditions.push({
        customerName: {
          equals: booking.name.trim(),
          mode: "insensitive",
        },
      });
    }

    if (bookingNameCleaned && bookingNameCleaned.length >= 3) {
      matchConditions.push({
        email: {
          contains: bookingNameCleaned,
          mode: "insensitive",
        },
      });
    }

    // Safeguard condition if the booking object has completely empty search parameters
    if (matchConditions.length === 0) {
      return res.json({
        success: true,
        booking_info: {
          name: booking.name,
          email: booking.email,
          phone: booking.phone,
          requested_at: booking.createdAt,
        },
        data: [],
      });
    }

    const prospectiveAppointments = await prisma.appointment.findMany({
      where: {
        createdAt: {
          gt: booking.createdAt, // Aligns perfectly with pipeline evaluation
        },
        OR: matchConditions,
      },
      orderBy: {
        createdAt: "desc",
      },
      include: {
        employee: {
          select: { id: true, name: true, colour: true },
        },
        assignedBy: {
          select: { id: true, name: true, colour: true },
        },
      },
    });

    // Mirroring strict match logic evaluation
    const filteredAppointments = prospectiveAppointments.filter((app) => {
      // Duplicated conditional break out logic from getSignInCustomers pipeline
      if (!app.createdAt || app.createdAt <= booking.createdAt) return false;

      const appEmail = app.email?.toLowerCase().trim() || "";
      const appPhoneCleaned = normalizePhone(app.phone);
      const appNameCleaned = normalizeName(app.customerName);

      const emailMatch = bookingEmail && appEmail === bookingEmail;
      const phoneMatch =
        bookingPhoneCleaned && appPhoneCleaned === bookingPhoneCleaned;
      const exactNameMatch =
        bookingNameCleaned && appNameCleaned === bookingNameCleaned;
      const nameInsideEmailMatch =
        bookingNameCleaned.length >= 3 && appEmail.includes(bookingNameCleaned);

      return emailMatch || phoneMatch || exactNameMatch || nameInsideEmailMatch;
    });

    return res.json({
      success: true,
      booking_info: {
        name: booking.name,
        email: booking.email,
        phone: booking.phone,
        requested_at: booking.createdAt,
      },
      data: filteredAppointments,
    });
  } catch (error: any) {
    console.error("Get Booked Appointments error:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });

const receiptAmount = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const amount = Number(value);
    return Number.isFinite(amount) ? amount : null;
  }
  return null;
};

const getReceiptActivityCounts = (
  value: unknown,
): { cash: number; card: number } => {
  const entries = Array.isArray(value)
    ? value
    : value && typeof value === "object"
      ? Object.values(value)
      : [];

  return entries.reduce(
    (counts, transaction) => {
      if (
        typeof transaction !== "object" ||
        transaction === null ||
        Array.isArray(transaction) ||
        (transaction as Record<string, unknown>).voided === true
      ) {
        return counts;
      }

      const payment = transaction as Record<string, unknown>;
      if ((receiptAmount(payment.cash) ?? 0) > 0) {
        counts.cash += 1;
      }
      if ((receiptAmount(payment.card) ?? 0) > 0) {
        counts.card += 1;
      }
      return counts;
    },
    { cash: 0, card: 0 },
  );
};

export const requestTattooArtistPaymentByUserId = async (
  req: Request,
  res: Response,
) => {
  try {
    const { user_id, start_date, end_date } = req.body;

    if (!user_id || !start_date || !end_date) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    // 1. Fetch Artist Details
    const user = await prisma.user.findUnique({
      where: { id: user_id },
    });

    if (!user) {
      return res.status(404).json({ error: "Artist not found" });
    }

    const artistName = user.name;
    const commRate = user.commission_service ?? 0.1;

    // 2. Setup Date Range
    const fromDate = dayjs(start_date);
    const toDate = dayjs(end_date);
    if (!fromDate.isValid() || !toDate.isValid() || fromDate.isAfter(toDate)) {
      return res.status(400).json({ error: "Invalid date range" });
    }

    const dailyLogs: any[] = [];
    const bookingFeeDetails: any[] = [];
    const receiptRows: Array<{
      date: string;
      name: string;
      deposit: number;
      depositCategory: string;
      total: number;
      tip: number;
      cashActivityCount: number;
      cardActivityCount: number;
    }> = [];
    const bookingFeeCandidates: {
      date: string;
      customer: string;
      volume: number;
      appointmentId: string;
    }[] = [];

    const dates: { date: dayjs.Dayjs; formattedDate: string }[] = [];
    for (
      let cursor = fromDate;
      cursor.isBefore(toDate) || cursor.isSame(toDate, "day");
      cursor = cursor.add(1, "day")
    ) {
      dates.push({
        date: cursor,
        formattedDate: cursor.format("MMDDYYYY"),
      });
    }

    // Fetch multiple days concurrently without overwhelming the external API.
    const dateBatchSize = 5;
    for (let offset = 0; offset < dates.length; offset += dateBatchSize) {
      const batch = dates.slice(offset, offset + dateBatchSize);
      const batchResults = await Promise.all(
        batch.map(async ({ date, formattedDate }) => {
          try {
            const response = await axios.post(
              "https://hyperinkersform.com/api/fetching",
              { endDate: formattedDate },
              { timeout: 30000 },
            );
            return { date, formattedDate, items: response.data?.data || [] };
          } catch (error) {
            console.error(
              `Error fetching artist payments for ${formattedDate}:`,
              error,
            );
            throw error;
          }
        }),
      );

      for (const { date, items } of batchResults) {
        // Filter for this specific artist
        const artistItems = items.filter(
          (i: any) =>
            i.artist?.toLowerCase() === artistName.toLowerCase() &&
            (i.status?.toLowerCase() === "paid" ||
              i.status?.toLowerCase() === "done"),
        );

        let dayPaidMoney = 0;
        let dayDeposit = 0;
        let dayTips = 0;

        artistItems.forEach((i: any) => {
          const paid = parseFloat(i?.paid_money) || 0;
          const deposit =
            i?.deposit_has_been_used === false
              ? 0
              : parseFloat(i?.deposit) || 0;
          const tip = parseFloat(i?.tip) || 0;
          const volume = paid + deposit;
          const customerName =
            `${i?.firstName ?? ""} ${i?.lastName ?? ""}`.trim() ||
            "Unknown customer";
          const depositCategory =
            typeof i?.deposit_category === "string"
              ? i.deposit_category.trim()
              : "";
          const activityCounts = getReceiptActivityCounts(i?.transactions);

          dayPaidMoney += paid;
          dayDeposit += deposit;
          dayTips += tip;
          receiptRows.push({
            date: date.format("MMM DD, YYYY"),
            name: customerName,
            deposit,
            depositCategory,
            total: volume,
            tip,
            cashActivityCount: activityCounts.cash,
            cardActivityCount: activityCounts.card,
          });

          // Check for Booking Fee (0.5%)
          if (typeof i?.appointment_id === "string" && i.appointment_id) {
            bookingFeeCandidates.push({
              date: date.format("MMM DD, YYYY"),
              customer: customerName,
              volume,
              appointmentId: i.appointment_id,
            });
          }
        });

        const dailyComm = (dayPaidMoney + dayDeposit) * commRate;

        dailyLogs.push({
          date: date.format("MMM DD, YYYY"),
          paidMoney: dayPaidMoney,
          deposit: dayDeposit,
          commission: dailyComm,
          tips: dayTips,
          subtotal: dailyComm + dayTips,
        });
      }

      if (offset + dateBatchSize < dates.length) {
        await delay(200);
      }
    }

    const appointmentIds = Array.from(
      new Set(bookingFeeCandidates.map((candidate) => candidate.appointmentId)),
    );
    if (appointmentIds.length > 0) {
      const bookedAppointments = await prisma.appointment.findMany({
        where: {
          id: { in: appointmentIds },
          assignedBy: {
            is: {
              position: "receptionist",
            },
          },
        },
        select: { id: true },
      });
      const bookedIds = new Set(
        bookedAppointments.map((appointment) => appointment.id),
      );
      for (const candidate of bookingFeeCandidates) {
        if (bookedIds.has(candidate.appointmentId)) {
          bookingFeeDetails.push({
            date: candidate.date,
            customer: candidate.customer,
            volume: candidate.volume,
            fee: candidate.volume * 0.005,
          });
        }
      }
    }

    // 3. Calculate Totals
    const totalVolume = dailyLogs.reduce(
      (acc, d) => acc + d.paidMoney + d.deposit,
      0,
    );
    const totalTips = dailyLogs.reduce((acc, d) => acc + d.tips, 0);
    const totalCommission = totalVolume * commRate;
    const totalBookingFees = bookingFeeDetails.reduce(
      (acc, f) => acc + f.fee,
      0,
    );
    const netPay = totalCommission + totalTips - totalBookingFees;

    const money = (value: number) => `$${value.toFixed(2)}`;
    const cashIcon =
      '<svg class="payment-icon" viewBox="0 0 24 16" role="img" aria-label="Cash"><rect x="1" y="1" width="22" height="14" rx="1.5"/><circle cx="12" cy="8" r="3"/><path d="M4 4c1 0 1.5-.5 1.5-1M20 12c-1 0-1.5.5-1.5 1"/></svg>';
    const cardIcon =
      '<svg class="payment-icon" viewBox="0 0 24 16" role="img" aria-label="Card"><rect x="1" y="1" width="22" height="14" rx="1.5"/><path d="M1 5h22M4 11h6"/></svg>';
    const receiptRowsByDate = receiptRows.reduce<
      Record<string, typeof receiptRows>
    >((groups, row) => {
      (groups[row.date] ??= []).push(row);
      return groups;
    }, {});
    const printableRows = Object.entries(receiptRowsByDate)
      .map(
        ([date, rows]) => `
          <section class="day-group">
            <div class="date">${escapeHtml(date)}</div>
            <div class="receipt-grid column-headings">
              <span>Name</span><span>Deposit</span><span>Total*</span><span>Tip</span>
            </div>
            ${rows
              .map(
                (row) => {
                  const depositLabel = row.depositCategory
                    ? `${money(row.deposit)} (${escapeHtml(row.depositCategory)})`
                    : money(row.deposit);
                  const hideSingleCardIcon =
                    row.cashActivityCount === 0 && row.cardActivityCount === 1;
                  const paymentIcons = hideSingleCardIcon
                    ? ""
                    : `${cashIcon.repeat(row.cashActivityCount)}${cardIcon.repeat(row.cardActivityCount)}`;

                  return `
                    <div class="receipt-grid entry">
                      <span class="name">${escapeHtml(row.name)}</span>
                      <span>${depositLabel}</span>
                      <span class="total-cell">
                        <span>${money(row.total)}</span>
                        <span class="payment-icons">${paymentIcons}</span>
                      </span>
                      <span>${money(row.tip)}</span>
                    </div>
                  `;
                },
              )
              .join("")}
          </section>
        `,
      )
      .join("");
    const receiptHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <style>
            @page { margin: 0; }
            * { box-sizing: border-box; }
            body { width: 80mm; margin: 0; padding: 1.5mm; color: #000; font: 11px Arial, sans-serif; }
            h1 { margin: 0 0 3px; font-size: 16px; text-align: center; }
            .subtitle { margin-bottom: 2px; text-align: center; font-size: 10px; }
            .rule { border-top: 1px dashed #000; margin: 5px 0; }
            .day-group { padding: 3px 0; border-bottom: 1px dashed #888; }
            .date { margin-bottom: 3px; font-size: 10px; font-weight: bold; }
            .receipt-grid { display: grid; grid-template-columns: 1.35fr 1.25fr 0.8fr 0.8fr; gap: 2px; align-items: start; }
            .receipt-grid > span { min-width: 0; overflow-wrap: anywhere; }
            .column-headings { padding-bottom: 2px; font-size: 8px; font-weight: bold; text-transform: uppercase; }
            .column-headings span:not(:first-child), .entry span:not(:first-child) { text-align: right; }
            .entry { padding: 2px 0; font-size: 9px; }
            .name { min-width: 0; overflow-wrap: anywhere; }
            .total-cell { display: flex; justify-content: flex-end; align-items: center; gap: 2px; flex-wrap: wrap; }
            .payment-icons { display: inline-flex; align-items: center; gap: 1px; }
            .payment-icon { width: 9px; height: 7px; fill: none; stroke: #000; stroke-width: 1.5; flex: 0 0 auto; }
            .note { margin: 4px 0; font-size: 9px; }
            .totals div { display: flex; justify-content: space-between; padding: 2px 0; }
            .total { margin-top: 3px; border-top: 1px solid #000; padding-top: 4px !important; font-size: 12px; font-weight: bold; }
          </style>
        </head>
        <body>
          <h1>HYPER INKER STUDIO</h1>
          <div class="subtitle">TATTOO ARTIST RECEIPT</div>
          <div class="subtitle">${escapeHtml(artistName)}</div>
          <div class="subtitle">${escapeHtml(fromDate.format("MMM DD, YYYY"))} - ${escapeHtml(toDate.format("MMM DD, YYYY"))}</div>
          <div class="rule"></div>
          ${
            printableRows ||
            '<div class="subtitle">No paid appointments for this period.</div>'
          }
          <div class="note">*Total includes deposit.</div>
          <div class="rule"></div>
          <div class="totals">
            <div><span>Commission (${(commRate * 100).toFixed(1)}%)</span><span>${money(totalCommission)}</span></div>
            <div><span>Tips</span><span>${money(totalTips)}</span></div>
            ${
              totalBookingFees > 0
                ? `<div><span>Booking fee deduction</span><span>-${money(totalBookingFees)}</span></div>`
                : ""
            }
            <div class="total"><span>FINAL PAYOUT</span><span>${money(netPay)}</span></div>
          </div>
        </body>
      </html>
    `;

    const safeArtistName =
      artistName.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") ||
      user.id;
    const browser = await puppeteer.launch({
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });
    let pdfBuffer: Uint8Array;
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 302, height: 100 });
      await page.setContent(receiptHtml, { waitUntil: "networkidle0" });
      const contentHeightPx = await page.evaluate(
        () => document.body.scrollHeight,
      );
      const receiptHeightMm = Math.ceil((contentHeightPx * 25.4) / 96 + 2);
      pdfBuffer = await page.pdf({
        width: "80mm",
        height: `${receiptHeightMm}mm`,
        printBackground: true,
        margin: { top: "0", right: "0", bottom: "0", left: "0" },
      });
    } finally {
      await browser.close();
    }

    const upload = await imageKit.upload({
      file: Buffer.from(pdfBuffer),
      fileName: `tattoo_receipt_${safeArtistName}_${fromDate.format("YYYYMMDD")}_${toDate.format("YYYYMMDD")}_${Date.now()}.pdf`,
      folder: "/tattoo-artist-paystub-prints",
    });
    const savedReceipt = await prisma.tattooArtistPaystubPrint.create({
      data: {
        start_date: fromDate.toDate(),
        end_date: toDate.toDate(),
        artist: artistName,
        pdf: upload.url,
      },
    });

    // 6. Return Data for Client-Side Rendering
    return res.json({
      success: true,
      receiptPdfUrl: savedReceipt.pdf,
      receiptRows,
      artist: {
        id: user.id,
        name: artistName,
        email: user.email,
        commRate: commRate,
      },
      period: {
        start: start_date,
        end: end_date,
        formatted: `${fromDate.format("MMM DD")} - ${toDate.format("MMM DD, YYYY")}`,
      },
      stats: {
        totalVolume,
        totalTips,
        totalCommission,
        totalBookingFees,
        netPay,
        totalWorkDays: dailyLogs.filter((d) => d.paidMoney > 0 || d.deposit > 0)
          .length,
      },
      dailyLogs,
      bookingFeeDetails,
    });
  } catch (error: any) {
    console.error("Payment Request Error:", error);
    return res.status(500).json({ error: error.message });
  }
};

export const getAllEmployees = async (req: Request, res: Response) => {
  const { userId } = (req as any).user as { userId?: string };
  if (!userId) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  // Get current user status
  const currentUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { isOwner: true, isAdmin: true },
  });

  if (!currentUser) {
    return res.status(404).json({ error: "User not found" });
  }

  let employees;

  // Full selection configuration including all database fields & new dynamic commission/KPI fields
  const completeUserSelection = {
    id: true,
    email: true,
    name: true,
    role: true,
    position: true,
    createdAt: true,
    colour: true,
    isAdmin: true,
    isOwner: true,
    percentage_clean: true,
    percentage_shared: true,
    percentage_work: true,
    phone_number: true,
    photo_url: true,
    show_on_calendar_booking: true,
    visible_on_calendar: true,
    slug: true,
    start_price: true,
    wage: true,
    new_wage: true,
    bonus_wage: true,
    extra_hour_wage: true,
    sale_content_bonus: true,
    is_reception: true,
    is_piercing: true,
    currentDeviceId: true,
    // --- New Dynamic Commission & KPI Fields ---
    commission_piercing: true,
    commission_service: true,
    commission_jewelry: true,
    commission_saline: true,
    review_bonus_rate: true,
    kpi_piercing_service_bonus: true,
    kpi_jewelry_bonus: true,
    is_paystub_on: true,
    booking_comission: true,
  };

  // Owners and Admins see the full list
  if (currentUser?.isOwner || currentUser?.isAdmin) {
    employees = await prisma.user.findMany({
      where: { deletedAt: null },
      select: completeUserSelection,
    });
  } else {
    // Standard employees only see themselves
    const employee = await prisma.user.findUnique({
      where: { id: userId },
      select: completeUserSelection,
    });

    employees = employee ? [employee] : [];
  }

  res.json(employees);
};

export const editEmployee = async (req: Request, res: Response) => {
  const { userId } = (req as any).user as { userId?: string };
  if (!userId) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const currentUser = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!currentUser) {
    return res.status(404).json({ error: "User not found" });
  }

  if (!currentUser?.isOwner) {
    return res.status(403).json({ error: "You do not have permission" });
  }

  const { staff_id, ...updatePayload } = req.body;

  if (!staff_id) {
    return res.status(400).json({ error: "Target staff_id is required" });
  }

  try {
    // Construct data dynamically to update whatever fields the user wants
    const updateData: any = {};

    const possibleFields = [
      "name",
      "email",
      "phone_number",
      "start_price",
      "colour",
      "photo_url",
      "percentage_clean",
      "percentage_work",
      "percentage_shared",
      "show_on_calendar_booking",
      "visible_on_calendar",
      "is_reception",
      "is_piercing",
      "position",
      "wage",
      "new_wage",
      "bonus_wage",
      "extra_hour_wage",
      "sale_content_bonus",
      "isAdmin",
      // --- New Dynamic Commission & Bonus Fields ---
      "commission_piercing",
      "commission_service",
      "commission_jewelry",
      "commission_saline",
      "review_bonus_rate",
      "kpi_piercing_service_bonus",
      "kpi_jewelry_bonus",
      "is_paystub_on",
      "booking_comission",
    ];

    possibleFields.forEach((field) => {
      if (updatePayload[field] !== undefined) {
        updateData[field] = updatePayload[field];
      }
    });

    const updatedEmployee = await prisma.user.update({
      where: { id: staff_id },
      data: updateData,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        position: true,
        colour: true,
        isAdmin: true,
        isOwner: true,
        percentage_clean: true,
        percentage_shared: true,
        percentage_work: true,
        phone_number: true,
        photo_url: true,
        show_on_calendar_booking: true,
        visible_on_calendar: true,
        slug: true,
        start_price: true,
        wage: true,
        new_wage: true,
        bonus_wage: true,
        extra_hour_wage: true,
        sale_content_bonus: true,
        is_reception: true,
        is_piercing: true,
        is_paystub_on: true,
        booking_comission: true,
      },
    });

    res.json(updatedEmployee);
  } catch (error) {
    console.error("Failed to update employee:", error);
    res.status(500).json({ message: "Failed to update employee" });
  }
};

export const addEmployee = async (req: Request, res: Response) => {
  try {
    const { userId } = (req as any).user as { userId?: string };
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!currentUser) {
      return res.status(404).json({ error: "User not found" });
    }

    if (!currentUser?.isAdmin && !currentUser?.isOwner) {
      return res.status(403).json({ error: "You do not have permission" });
    }

    const { email, password, name, ...optionalFields } = req.body;

    // Strict validation only on critical creation properties
    if (!email || !password || !name) {
      return res
        .status(400)
        .json({ error: "Email, password, and name are required parameters." });
    }

    // Soft-deleted users keep their email, which is still unique in the database
    const existing = await prisma.user.findUnique({
      where: { email },
      select: { deletedAt: true },
    });
    if (existing) {
      return res.status(409).json({
        error: existing.deletedAt
          ? "This email belongs to a deleted employee account. Please use a different email."
          : "This email is already in use. Please use a different email.",
      });
    }

    const hashed = await bcrypt.hash(password, 10);
    const nano = customAlphabet("abcdefghijklmnopqrstuvwxyz0123456789", 5);
    const base =
      slugify(name || "user", { lower: true, strict: true }) || "user";
    const slug = `${base}-${nano()}`;

    // Safely structure creation data using explicit fallbacks or incoming requests values
    const user = await prisma.user.create({
      data: {
        email,
        password: hashed,
        name,
        slug,
        role: "employee",
        colour:
          optionalFields.colour !== undefined ? optionalFields.colour : null,
        start_price:
          optionalFields.start_price !== undefined
            ? optionalFields.start_price
            : null,
        isAdmin: !!optionalFields.isAdmin,
        phone_number:
          optionalFields.phone_number !== undefined
            ? optionalFields.phone_number
            : "111-111-1111",
        position:
          optionalFields.position !== undefined
            ? optionalFields.position
            : "general",
        wage: optionalFields.wage !== undefined ? optionalFields.wage : 0,
        new_wage:
          optionalFields.new_wage !== undefined ? optionalFields.new_wage : 0,
        bonus_wage:
          optionalFields.bonus_wage !== undefined
            ? optionalFields.bonus_wage
            : 0,
        extra_hour_wage:
          optionalFields.extra_hour_wage !== undefined
            ? optionalFields.extra_hour_wage
            : 0,
        sale_content_bonus:
          optionalFields.sale_content_bonus !== undefined
            ? optionalFields.sale_content_bonus
            : 0,
        percentage_clean:
          optionalFields.percentage_clean !== undefined
            ? optionalFields.percentage_clean
            : 0,
        percentage_shared:
          optionalFields.percentage_shared !== undefined
            ? optionalFields.percentage_shared
            : 0,
        percentage_work:
          optionalFields.percentage_work !== undefined
            ? optionalFields.percentage_work
            : 0,
        show_on_calendar_booking: !!optionalFields.show_on_calendar_booking,
        is_reception: !!optionalFields.is_reception,
        is_piercing: !!optionalFields.is_piercing,
        photo_url:
          optionalFields.photo_url !== undefined
            ? optionalFields.photo_url
            : null,
      },
    });

    return res.status(201).json({
      id: user.id,
      email: user.email,
      role: user.role,
      position: user.position,
    });
  } catch (error: any) {
    // The email can be taken between the check above and the insert
    if (error?.code === "P2002" && error.meta?.target?.includes("email")) {
      return res.status(409).json({
        error: "This email is already in use. Please use a different email.",
      });
    }
    console.error("Error creating employee:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
};

/**
 * Helper function to securely load terminal credentials based on explicit device selections.
 */
const getTerminalCredentials = (deviceNumber: string) => {
  if (deviceNumber === "terminal_2") {
    return {
      Tpn: process.env.DEJAVOO_TPN_SECOND,
      Authkey: process.env.DEJAVOO_AUTH_KEY_SECOND,
      RegisterId: process.env.DEJAVOO_REGISTER_ID_SECOND,
      MerchantNumber: process.env.DEJAVOO_MERCHANT_NUMBER!,
    };
  }
  // Default fallback or explicit terminal_1 routing
  return {
    Tpn: process.env.DEJAVOO_TPN,
    Authkey: process.env.DEJAVOO_AUTH_KEY,
    RegisterId: process.env.DEJAVOO_REGISTER_ID,
    MerchantNumber: process.env.DEJAVOO_MERCHANT_NUMBER!,
  };
};

export const getDejavooTrackingReport = async (
  req: Request,
  res: Response,
) => {
  try {
    const { userId } = (req as any).user as { userId?: string };
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const currentUser = await prisma.user.findUnique({ where: { id: userId } });
    if (!currentUser) return res.status(404).json({ error: "User not found" });
    if (currentUser.isOwner !== true) {
      return res.status(403).json({ error: "Access denied. Owners only." });
    }

    const { start_date, end_date } = req.query;
    const texasTimezone = "America/Chicago";
    const isValidDate = (value: unknown): value is string => {
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
      }
      const parsed = dayjs.tz(value, texasTimezone);
      return parsed.isValid() && parsed.format("YYYY-MM-DD") === value;
    };

    if (!isValidDate(start_date) || !isValidDate(end_date)) {
      return res.status(400).json({
        success: false,
        error: "start_date and end_date must be valid YYYY-MM-DD dates.",
      });
    }

    const startDay = dayjs.tz(start_date, texasTimezone).startOf("day");
    const endDay = dayjs.tz(end_date, texasTimezone).startOf("day");
    if (startDay.isAfter(endDay)) {
      return res.status(400).json({
        success: false,
        error: "start_date must be on or before end_date.",
      });
    }

    const where: Prisma.TrackingPaymentWhereInput = {
      createdAt: {
        gte: startDay.toDate(),
        lt: endDay.add(1, "day").toDate(),
      },
      statusCode: "0000",
      voided: false,
      NOT: {
        transactionType: { contains: "return", mode: "insensitive" },
      },
    };
    const sums = {
      amount: true as const,
      tipAmount: true as const,
      feeAmount: true as const,
      taxAmount: true as const,
      totalAmount: true as const,
    };

    const [totals, terminalGroups, artistGroups] = await Promise.all([
      prisma.trackingPayment.aggregate({
        where,
        _count: { _all: true as const },
        _sum: sums,
      }),
      prisma.trackingPayment.groupBy({
        by: ["device_number"],
        where,
        _count: { _all: true as const },
        _sum: sums,
      }),
      prisma.trackingPayment.groupBy({
        by: ["artist"],
        where,
        _count: { _all: true as const },
        _sum: sums,
      }),
    ]);

    type PaymentSums = {
      amount: number | null;
      tipAmount: number | null;
      feeAmount: number | null;
      taxAmount: number | null;
      totalAmount: number | null;
    };
    const roundCurrency = (value: number | null | undefined) =>
      Math.round((value ?? 0) * 100) / 100;
    const toAmounts = (
      count: number,
      values: PaymentSums | null | undefined,
    ) => ({
      transactionCount: count,
      amount: roundCurrency(values?.amount),
      tipAmount: roundCurrency(values?.tipAmount),
      feeAmount: roundCurrency(values?.feeAmount),
      taxAmount: roundCurrency(values?.taxAmount),
      totalAmount: roundCurrency(values?.totalAmount),
    });

    const terminalMap = new Map<string, ReturnType<typeof toAmounts>>();
    for (const group of terminalGroups) {
      const terminal = group.device_number || "terminal_1";
      const current = terminalMap.get(terminal);
      const amounts = toAmounts(group._count._all, group._sum);
      if (current) {
        current.transactionCount += amounts.transactionCount;
        current.amount += amounts.amount;
        current.tipAmount += amounts.tipAmount;
        current.feeAmount += amounts.feeAmount;
        current.taxAmount += amounts.taxAmount;
        current.totalAmount += amounts.totalAmount;
      } else {
        terminalMap.set(terminal, amounts);
      }
    }

    return res.json({
      success: true,
      meta: {
        start_date,
        end_date,
        timezone: texasTimezone,
        recordCount: totals._count._all,
      },
      totals: toAmounts(totals._count._all, totals._sum),
      byTerminal: Array.from(terminalMap, ([terminal, values]) => ({
        terminal,
        ...values,
      })).sort((a, b) => a.terminal.localeCompare(b.terminal)),
      byArtist: artistGroups
        .map((group) => ({
          artist: group.artist.trim() || "Unknown artist",
          ...toAmounts(group._count._all, group._sum),
        }))
        .sort(
          (a, b) =>
            b.transactionCount - a.transactionCount ||
            a.artist.localeCompare(b.artist),
        ),
    });
  } catch (error: any) {
    console.error("Error fetching Dejavoo tracking report:", error.message);
    return res.status(500).json({
      success: false,
      error: "Failed to fetch Dejavoo tracking report.",
    });
  }
};

export const getPaidPayments = async (req: Request, res: Response) => {
  try {
    const { userId } = (req as any).user as { userId?: string };
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const currentUser = await prisma.user.findUnique({ where: { id: userId } });
    if (!currentUser) return res.status(404).json({ error: "User not found" });

    // STRICT OWNER CHECK
    if (currentUser.isOwner !== true) {
      return res.status(403).json({ error: "Access denied. Owners only." });
    }

    // Extract optional query parameters from request
    const { search_key, selected_date } = req.query;

    // Define the business location timezone anchor
    const texasTimezone = "America/Chicago";

    // Establish dynamic date boundaries
    let targetDay = dayjs().tz(texasTimezone);

    if (
      selected_date &&
      typeof selected_date === "string" &&
      selected_date.trim() !== ""
    ) {
      targetDay = dayjs.tz(selected_date.trim(), texasTimezone);
    }

    // Capture the 24-hour absolute block limits converted safely to JS Date instances for Prisma
    const startOfDayTx = targetDay.startOf("day").toDate();
    const endOfDayTx = targetDay.endOf("day").toDate();

    // Define baseline filtering rules: Must be approved/cash AND fall within the dynamic daily timestamp window
    const baseWhereClause: any = {
      createdAt: {
        gte: startOfDayTx,
        lte: endOfDayTx,
      },
      OR: [{ statusCode: "0000" }],
    };

    // Advanced search logic capturing both standard data and sensitive identifiers
    if (
      search_key &&
      typeof search_key === "string" &&
      search_key.trim() !== ""
    ) {
      const parsedSearch = search_key.trim();

      baseWhereClause.AND = [
        {
          OR: [
            // Standard customer identifier search
            { customer_name: { contains: parsedSearch, mode: "insensitive" } },
            { artist: { contains: parsedSearch, mode: "insensitive" } },
            { referenceId: { contains: parsedSearch, mode: "insensitive" } },
          ],
        },
      ];
    }

    // Execute query with a safety cap returning only the latest 200 items
    const paidPayments = await prisma.trackingPayment.findMany({
      where: baseWhereClause,
      orderBy: { createdAt: "desc" },
      take: 200, // Forces performance optimization limit
    });

    return res.json({ success: true, data: paidPayments });
  } catch (err: any) {
    console.error("Error fetching paid payments:", err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
};

export const voidPaymentRequest = async (req: Request, res: Response) => {
  let reversalStarted = false;
  try {
    const { userId } = (req as any).user as { userId?: string };
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const currentUser = await prisma.user.findUnique({ where: { id: userId } });
    if (!currentUser) return res.status(404).json({ error: "User not found" });

    if (currentUser.isOwner !== true) {
      return res
        .status(403)
        .json({ error: "Access denied. Only owners can void transactions." });
    }

    const { tracking_payment_id, device_number, extra_data } = req.body;
    if (!tracking_payment_id) {
      return res
        .status(400)
        .json({ success: false, error: "tracking_payment_id is required." });
    }

    const originalPayment = await prisma.trackingPayment.findUnique({
      where: { id: tracking_payment_id },
    });

    if (!originalPayment) {
      return res
        .status(404)
        .json({ success: false, error: "Payment record not found." });
    }

    if (
      originalPayment.voided ||
      originalPayment.transactionType === "ReversalPending" ||
      originalPayment.transactionType.toLowerCase().includes("return")
    ) {
      return res
        .status(409)
        .json({ success: false, error: "This payment is already reversed or requires review." });
    }

    const voidAmount = originalPayment.totalAmount ?? originalPayment.amount;
    if (
      typeof voidAmount !== "number" ||
      !Number.isFinite(voidAmount) ||
      voidAmount <= 0 ||
      Math.abs(voidAmount * 100 - Math.round(voidAmount * 100)) > 1e-7
    ) {
      return res.status(409).json({
        success: false,
        error: "The original payment amount is invalid. No void was attempted.",
      });
    }

    try {
      await reverseExternalFormPayment(originalPayment, extra_data, "voided", true);
    } catch (error) {
      console.error("Could not verify Firebase records before void:", error);
      return res.status(409).json({
        success: false,
        error: "Could not verify the original Firebase payment records. No void was attempted.",
      });
    }

    const claim = await prisma.trackingPayment.updateMany({
      where: {
        id: tracking_payment_id,
        voided: false,
        transactionType: originalPayment.transactionType,
      },
      data: { transactionType: "ReversalPending" },
    });
    if (claim.count !== 1) {
      return res.status(409).json({
        success: false,
        error: "Another reversal is already in progress or this payment has changed.",
      });
    }

    // --- CASH/CASHAPP BYPASS ---
    if (
      originalPayment.paymentType === "Cash" ||
      originalPayment.paymentType === "CashApp"
    ) {
      reversalStarted = true;
      await reverseExternalFormPayment(originalPayment, extra_data);
      const updatedCashRecord = await prisma.trackingPayment.update({
        where: { id: tracking_payment_id },
        data: {
          voided: true,
          transactionType: "VoidedPayment",
          reversal: { create: { type: "voided", amount: voidAmount } },
        },
      });
      return res.json({
        success: true,
        message: "Cash voided internally.",
        record: updatedCashRecord,
      });
    }

    // --- CARD VOID OPERATION ---
    const targetDevice =
      device_number || originalPayment.device_number || "terminal_1";
    const { Tpn, Authkey, RegisterId } = getTerminalCredentials(targetDevice);

    if (!Tpn || !Authkey) {
      await prisma.trackingPayment.update({
        where: { id: tracking_payment_id },
        data: { transactionType: originalPayment.transactionType },
      });
      return res.status(500).json({
        success: false,
        error: `Missing essential terminal config (Tpn/Authkey) for identifier: ${targetDevice}`,
      });
    }

    // ==========================================
    // CRITICAL DEJAVOO ID ALIGNMENT DEBUGS
    // ==========================================
    console.log("=== [DEJAVOO DEEP TELEMETRY START] ===");
    console.log("[DB VALUES FOUND]:", {
      pnReferenceId: originalPayment.pnReferenceId, // Primary Dejavoo Transaction ID
      transactionNumber: originalPayment.transactionNumber, // Sequential identifier in batch
      referenceId: originalPayment.referenceId, // App POS unique reference
      totalAmount: originalPayment.totalAmount, // Amount + Surcharge processing fee
      amount: originalPayment.amount, // Pure base price
    });

    const payload = {
      Tpn: Tpn.trim(),
      Authkey: Authkey.trim(),
      RegisterId: RegisterId ? RegisterId.trim() : "",
      MerchantNumber: null,
      PaymentType: "Credit",

      // FIX 1: Omit your custom application reference string ("V_028") so Dejavoo's
      // routing router doesn't pull a false match on fallback digits.
      ReferenceId: originalPayment.referenceId,

      // FIX 2: Explicitly target the immutable gateway payment reference token
      PNReferenceId: originalPayment.pnReferenceId || undefined,
      TransactionNumber: originalPayment.transactionNumber || undefined,

      // Match the exact processing authorization amount string ($1.03)
      Amount: voidAmount,

      PrintReceipt: "No",
      GetReceipt: "No",
      CaptureSignature: false,
      GetExtendedData: true,
      IsReadyForIS: false,
    };

    console.log("=== [DEJAVOO DEEP TELEMETRY END] ===");

    reversalStarted = true;
    const response = await axios.post(
      "https://spinpos.net/v2/Payment/Void",
      payload,
      { headers: { "Content-Type": "application/json" }, timeout: 240000 },
    );

    const dejavooResult = response.data;

    if (typeof dejavooResult?.GeneralResponse?.StatusCode !== "string" ||
        !dejavooResult.GeneralResponse.StatusCode) {
      throw new Error("Terminal response did not confirm the void outcome.");
    }

    if (dejavooResult?.GeneralResponse?.StatusCode !== "0000") {
      await prisma.trackingPayment.update({
        where: { id: tracking_payment_id },
        data: { transactionType: originalPayment.transactionType },
      });
      return res.status(422).json({
        success: false,
        error:
          dejavooResult?.GeneralResponse?.Message ||
          "Terminal rejected void execution.",
        detailedMessage: dejavooResult?.GeneralResponse?.DetailedMessage,
        dejavoo: dejavooResult,
      });
    }

    await reverseExternalFormPayment(originalPayment, extra_data);
    const updatedCardRecord = await prisma.trackingPayment.update({
      where: { id: tracking_payment_id },
      data: {
        voided: true,
        transactionType: "VoidedCardPayment",
        statusCode: dejavooResult?.GeneralResponse?.StatusCode,
        message: dejavooResult?.GeneralResponse?.Message,
        detailedMessage: dejavooResult?.GeneralResponse?.DetailedMessage,
        device_number: targetDevice,
        reversal: { create: { type: "voided", amount: voidAmount } },
      },
    });

    return res.json({
      success: true,
      message: "Card transaction voided successfully.",
      dejavoo: dejavooResult,
      cardRecord: updatedCardRecord,
    });
  } catch (err: any) {
    console.error("=== [VOID EXCEPTION TELEMETRY] ===");
    if (err.response) {
      console.error("Status Code Received:", err.response.status);
      console.error(
        "Payload Trace Body:",
        JSON.stringify(err.response.data, null, 2),
      );
    } else {
      console.error("System Runtime Error Message:", err.message);
    }
    return res.status(500).json({
      success: false,
      error: reversalStarted
        ? "The void outcome or synchronization is uncertain. Do not retry; verify the terminal and payment records."
        : "The void could not be started. Check the payment record before retrying.",
    });
  }
};
/**
 * Secondary downstream webhook helper synchronization module
 */
export const reverseExternalFormPayment = async (
  originalPayment: any,
  extra_data: any,
  status: "voided" | "refunded" = "voided",
  validateOnly = false,
) => {
  try {
    const documentId = originalPayment.document_id;
    const realtimeDbId = extra_data?.id;
    const collectionId = extra_data?.collectionId;
    const segment = originalPayment.item_service;

    if (
      typeof documentId !== "string" ||
      !documentId ||
      (extra_data?.documentId && extra_data.documentId !== documentId) ||
      (realtimeDbId !== undefined &&
        (typeof realtimeDbId !== "string" || !realtimeDbId)) ||
      (collectionId !== undefined &&
        (typeof collectionId !== "string" || !/^\d{8}$/.test(collectionId))) ||
      (segment !== "piercing" && segment !== "tattoo")
    ) {
      throw new Error("Missing or invalid Firebase payment identifiers.");
    }

    const webhookUrl = `https://hyperinkersform.com/api/${segment}/payment`;

    const payload = {
      tracking_payment_id: originalPayment.id,
      status,
      paid_money: 0,
      documentId,
      collectionId,
      id: realtimeDbId,
      // Lets the webhook locate the record when collectionId/id are not supplied.
      payment_created_at: originalPayment.createdAt,
    };

    console.log(
      `[WEBHOOK SYNC] Routing data reversal to [${segment.toUpperCase()}] target: ${webhookUrl}`,
    );

    const response = validateOnly
      ? await axios.post(webhookUrl, payload, {
          headers: { "Content-Type": "application/json" },
          timeout: 30000,
        })
      : await axios.patch(webhookUrl, payload, {
          headers: { "Content-Type": "application/json" },
          timeout: 30000,
        });

    if (response.data?.success !== true) {
      throw new Error("Firebase payment verification or update was not confirmed.");
    }

    console.log("[WEBHOOK SYNC SUCCESS]:", response.data);
    return response.data;
  } catch (err: any) {
    console.error(
      "Failed downstream webhook data sync reversal:",
      err.response?.data || err.message,
    );
    throw err;
  }
};

export const returnPaymentRequest = async (req: Request, res: Response) => {
  let reversalStarted = false;
  try {
    // --- AUTH & OWNER VALIDATION ---
    const { userId } = (req as any).user as { userId?: string };
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const currentUser = await prisma.user.findUnique({ where: { id: userId } });
    if (!currentUser) return res.status(404).json({ error: "User not found" });

    if (currentUser.isOwner !== true) {
      return res
        .status(403)
        .json({ error: "Access denied. Only owners can process returns." });
    }

    const { tracking_payment_id, device_number, amount_override, extra_data } =
      req.body;
    if (!tracking_payment_id) {
      return res
        .status(400)
        .json({ success: false, error: "tracking_payment_id is required." });
    }

    const originalPayment = await prisma.trackingPayment.findUnique({
      where: { id: tracking_payment_id },
    });

    if (!originalPayment) {
      return res
        .status(404)
        .json({ success: false, error: "Original payment record not found." });
    }

    if (
      originalPayment.voided ||
      originalPayment.transactionType === "ReversalPending" ||
      originalPayment.transactionType.toLowerCase().includes("return")
    ) {
      return res.status(409).json({
        success: false,
        error: "This payment is already reversed or requires review.",
      });
    }

    // Determine return value: prioritize a custom partial refund amount, fallback to total processing volume
    const originalAmount = originalPayment.totalAmount || originalPayment.amount;
    const returnAmount =
      amount_override !== undefined ? Number(amount_override) : originalAmount;
    if (
      typeof returnAmount !== "number" ||
      !Number.isFinite(returnAmount) ||
      returnAmount <= 0 ||
      typeof originalAmount !== "number" ||
      !Number.isFinite(originalAmount) ||
      returnAmount > originalAmount ||
      Math.abs(returnAmount * 100 - Math.round(returnAmount * 100)) > 1e-7
    ) {
      return res.status(400).json({
        success: false,
        error: "Refund amount must be positive, no greater than the payment, and have at most two decimal places.",
      });
    }
    if (
      originalPayment.paymentType !== "Cash" &&
      originalPayment.paymentType !== "CashApp" &&
      returnAmount !== originalAmount
    ) {
      return res.status(400).json({
        success: false,
        error: "Partial card refunds are not supported. Refund the full amount.",
      });
    }

    try {
      await reverseExternalFormPayment(originalPayment, extra_data, "refunded", true);
    } catch (error) {
      console.error("Could not verify Firebase records before refund:", error);
      return res.status(409).json({
        success: false,
        error: "Could not verify the original Firebase payment records. No refund was attempted.",
      });
    }

    const claim = await prisma.trackingPayment.updateMany({
      where: {
        id: tracking_payment_id,
        voided: false,
        transactionType: originalPayment.transactionType,
      },
      data: { transactionType: "ReversalPending" },
    });
    if (claim.count !== 1) {
      return res.status(409).json({
        success: false,
        error: "Another reversal is already in progress or this payment has changed.",
      });
    }

    // --- CASH/CASHAPP BYPASS RUNTIMES ---
    if (
      originalPayment.paymentType === "Cash" ||
      originalPayment.paymentType === "CashApp"
    ) {
      reversalStarted = true;
      await reverseExternalFormPayment(originalPayment, extra_data, "refunded");
      const updatedCashRecord = await prisma.trackingPayment.update({
        where: { id: tracking_payment_id },
        data: {
          transactionType: "ReturnedPayment",
          reversal: { create: { type: "refunded", amount: returnAmount } },
        },
      });

      return res.json({
        success: true,
        message: "Cash payment return logged internally.",
        record: updatedCashRecord,
        refundedAmount: returnAmount,
      });
    }

    // --- CARD RETURN OPERATION ---
    const targetDevice =
      device_number || originalPayment.device_number || "terminal_1";
    const { Tpn, Authkey, RegisterId } = getTerminalCredentials(targetDevice);

    if (!Tpn || !Authkey) {
      await prisma.trackingPayment.update({
        where: { id: tracking_payment_id },
        data: { transactionType: originalPayment.transactionType },
      });
      return res.status(500).json({
        success: false,
        error: `Missing essential terminal config (Tpn/Authkey) for identifier: ${targetDevice}`,
      });
    }

    // ==========================================
    // DEJAVOO RETURN TELEMETRY ALIGNMENT
    // ==========================================
    console.log("=== [DEJAVOO RETURN TELEMETRY START] ===");
    console.log("[DB TARGET VALUES]:", {
      pnReferenceId: originalPayment.pnReferenceId,
      transactionNumber: originalPayment.transactionNumber,
      referenceId: originalPayment.referenceId,
      targetReturnAmount: returnAmount,
    });

    const payload = {
      Tpn: Tpn.trim(),
      Authkey: Authkey.trim(),
      RegisterId: RegisterId ? RegisterId.trim() : "",
      MerchantNumber: null,
      PaymentType: "Credit",

      // Pass the original unique cross-reference tag or append a return suffix if required
      ReferenceId: originalPayment.referenceId,

      // Fix: Ensure Amount is string-serialized (usually 2 decimal places matching financial strings)
      Amount: returnAmount?.toFixed(2),

      // Optional mapping additions standard to Dejavoo reference schemas
      PNReferenceId: originalPayment.pnReferenceId || undefined,
      TransactionNumber: originalPayment.transactionNumber || undefined,

      PrintReceipt: "No",
      GetReceipt: "No",
      CaptureSignature: false,
      GetExtendedData: true,
      IsReadyForIS: false,
      CallbackInfo: { Url: "" },

      // 🌟 FIX: Omit empty tracking keys entirely so they don't break string min-length validations
      ReconId: undefined,
      IsvId: undefined,
      CustomFields: {},
    };

    console.log("=== [DEJAVOO RETURN TELEMETRY END] ===");

    // Post to standard production SpinPOS endpoint matrix matching your application setup
    reversalStarted = true;
    const response = await axios.post(
      "https://spinpos.net/v2/Payment/Return",
      payload,
      { headers: { "Content-Type": "application/json" }, timeout: 240000 },
    );

    const dejavooResult = response.data;

    if (typeof dejavooResult?.GeneralResponse?.StatusCode !== "string" ||
        !dejavooResult.GeneralResponse.StatusCode) {
      throw new Error("Terminal response did not confirm the refund outcome.");
    }

    if (dejavooResult?.GeneralResponse?.StatusCode !== "0000") {
      await prisma.trackingPayment.update({
        where: { id: tracking_payment_id },
        data: { transactionType: originalPayment.transactionType },
      });
      return res.status(422).json({
        success: false,
        error:
          dejavooResult?.GeneralResponse?.Message ||
          "Terminal rejected return deployment.",
        detailedMessage: dejavooResult?.GeneralResponse?.DetailedMessage,
        dejavoo: dejavooResult,
      });
    }

    await reverseExternalFormPayment(originalPayment, extra_data, "refunded");
    const updatedCardRecord = await prisma.trackingPayment.update({
      where: { id: tracking_payment_id },
      data: {
        transactionType: "ReturnedCardPayment",
        statusCode: dejavooResult?.GeneralResponse?.StatusCode,
        message: dejavooResult?.GeneralResponse?.Message,
        detailedMessage: dejavooResult?.GeneralResponse?.DetailedMessage,
        device_number: targetDevice,
        reversal: { create: { type: "refunded", amount: returnAmount } },
      },
    });

    return res.json({
      success: true,
      message: "Card transaction processed for return successfully.",
      dejavoo: dejavooResult,
      cardRecord: updatedCardRecord,
      refundedAmount: returnAmount,
    });
  } catch (err: any) {
    console.error("=== [RETURN TRANSACTION EXCEPTION TELEMETRY] ===");
    if (err.response) {
      console.error("Status Code Received:", err.response.status);
      console.error(
        "Payload Trace Body:",
        JSON.stringify(err.response.data, null, 2),
      );
    } else {
      console.error("System Runtime Error Message:", err.message);
    }
    return res.status(500).json({
      success: false,
      error: reversalStarted
        ? "The refund outcome or synchronization is uncertain. Do not retry; verify the terminal and payment records."
        : "The refund could not be started. Check the payment record before retrying.",
    });
  }
};

const ZONE = "America/Chicago";
export const getDailyReportFormBySelectedMonthYear = async (
  req: Request,
  res: Response,
) => {
  try {
    const { userId } = (req as any).user as { userId?: string };
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!currentUser?.isOwner) {
      return res.status(403).json({ error: "You do not have permission" });
    }

    const { month, year } = req.query as { month?: string; year?: string };

    if (!month || !year) {
      return res.status(400).json({
        message: "Missing required query parameters: month and year.",
      });
    }

    const monthNum = parseInt(month, 10);
    const yearNum = parseInt(year, 10);

    if (isNaN(monthNum) || monthNum < 1 || monthNum > 12 || isNaN(yearNum)) {
      return res
        .status(400)
        .json({ message: "Invalid month or year values supplied." });
    }

    // 🗓️ Compute timezone safe start and end points for database lookup
    const paddedMonth = monthNum.toString().padStart(2, "0");
    const startOfMonth = dayjs
      .tz(`${yearNum}-${paddedMonth}-01`, ZONE)
      .startOf("month");
    const endOfMonth = startOfMonth.endOf("month");

    // Pull report items matching the time window
    const reports = await prisma.dailyReportForm.findMany({
      where: {
        date: {
          gte: startOfMonth.utc().toDate(),
          lte: endOfMonth.utc().toDate(),
        },
      },
      orderBy: [{ date: "asc" }, { artist: "asc" }],
    });

    // 📊 Group results by calendar dates for scannable UI rendering arrays
    const groupedByDate: Record<string, any[]> = {};

    reports.forEach((report) => {
      // Re-localize DB UTC date stamp back to store display string
      const dateKey = dayjs(report.date).tz(ZONE).format("YYYY-MM-DD");

      if (!groupedByDate[dateKey]) {
        groupedByDate[dateKey] = [];
      }

      // Safe fallbacks in case DB fields are nullable
      const card = report.card || 0;
      const cash = report.cash || 0;
      const term1 = report.card_terminal_1 || 0;
      const term2 = report.card_terminal_2 || 0;

      groupedByDate[dateKey].push({
        id: report.id,
        artist: report.artist,
        service: report.service,
        card,
        cash,
        card_terminal_1: term1,
        card_terminal_2: term2,
        totalRevenue: card + cash + term1 + term2,
        formPaid: report.formPaid,
        formNotPaid: report.formNotPaid,
        totalForm: report.totalForm,
      });
    });

    return res.status(200).json({
      meta: {
        year: yearNum,
        month: monthNum,
        recordCount: reports.length,
      },
      data: groupedByDate,
    });
  } catch (error: any) {
    console.error("❌ Error fetching monthly report summary:", error.message);
    return res.status(500).json({
      message: "Internal server error reading monthly metrics summaries.",
    });
  }
};

export const getDailyReportBySelectedDate = async (
  req: Request,
  res: Response,
) => {
  try {
    const { userId } = (req as any).user as { userId?: string };
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!currentUser?.isOwner) {
      return res.status(403).json({ error: "You do not have permission" });
    }
    const name = currentUser.name;
    const { date } = req.query as { date?: string };

    if (!date) {
      return res.status(400).json({
        message: "Missing required query parameter: date (YYYY-MM-DD).",
      });
    }

    // Parse and validate date strictly using timezone boundary
    const targetDate = dayjs.tz(date, ZONE);
    if (!targetDate.isValid()) {
      return res.status(400).json({
        message: "Invalid date format provided. Expected YYYY-MM-DD.",
      });
    }

    const startOfTargetDay = targetDate.startOf("day");
    const endOfTargetDay = targetDate.endOf("day");

    // Pull records strictly within the 24-hour window of that target date
    const reports = await prisma.dailyReportForm.findMany({
      where: {
        date: {
          gte: startOfTargetDay.utc().toDate(),
          lte: endOfTargetDay.utc().toDate(),
        },
      },
      orderBy: [{ service: "asc" }, { artist: "asc" }],
    });

    // Compute aggregated daily stats (including new terminals & calculated card total)
    const totals = reports.reduce(
      (acc, report) => {
        const terminalSum =
          (report.card_terminal_1 || 0) + (report.card_terminal_2 || 0);
        // Total card is direct card field + both terminal amounts
        const totalCardAmount = (report.card || 0) + terminalSum;

        acc.card += report.card || 0;
        acc.cash += report.cash || 0;
        acc.terminal1 += report.card_terminal_1 || 0;
        acc.terminal2 += report.card_terminal_2 || 0;
        acc.totalTerminal += terminalSum;
        acc.totalRevenue += totalCardAmount + (report.cash || 0);
        acc.formPaid += report.formPaid || 0;
        acc.formNotPaid += report.formNotPaid || 0;
        acc.totalForm += report.totalForm || 0;
        return acc;
      },
      {
        card: 0,
        cash: 0,
        terminal1: 0,
        terminal2: 0,
        totalTerminal: 0,
        totalRevenue: 0,
        formPaid: 0,
        formNotPaid: 0,
        totalForm: 0,
      },
    );

    // Map response records to include individual item calculations
    const formattedRecords = reports.map((report) => {
      const terminalSum =
        (report.card_terminal_1 || 0) + (report.card_terminal_2 || 0);
      const computedCardTotal = (report.card || 0) + terminalSum;

      return {
        id: report.id,
        artist: report.artist,
        service: report.service,
        card: report.card,
        cash: report.cash,
        card_terminal_1: report.card_terminal_1,
        card_terminal_2: report.card_terminal_2,
        terminal: terminalSum,
        totalRevenue: computedCardTotal + report.cash,
        formPaid: report.formPaid,
        formNotPaid: report.formNotPaid,
        totalForm: report.totalForm,
      };
    });

    return res.status(200).json({
      meta: {
        date: targetDate.format("YYYY-MM-DD"),
        recordCount: reports.length,
      },
      totals,
      data: formattedRecords,
    });
  } catch (error: any) {
    console.error(
      "❌ Error fetching single day report summary:",
      error.message,
    );
    return res.status(500).json({
      message: "Internal server error reading daily metrics summary.",
    });
  }
};

export const getKpiForPiercingArtist = async (req: Request, res: Response) => {
  try {
    const { userId } = (req as any).user as { userId?: string };
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!currentUser) {
      return res.status(404).json({ error: "User not found" });
    }

    const { start_date, end_date } = req.body;
    const targetDate = start_date ? dayjs(start_date) : dayjs();

    // Determine target artists based on permissions
    let targetArtists: string[] = [];
    if (currentUser.isOwner) {
      targetArtists = ["Nicole", "Yen", "Zoe"];
    } else {
      if (!currentUser.name) {
        return res.status(400).json({ error: "User name not configured" });
      }
      targetArtists = [currentUser.name];
    }

    const startOfMonth = targetDate.startOf("month").toDate();
    const endOfMonth = targetDate.endOf("month").toDate();
    const twelveMonthsAgoDate = targetDate
      .subtract(12, "month")
      .startOf("month")
      .toDate();

    const results: any[] = [];

    for (const artistName of targetArtists) {
      // 1. Calculate current month totals from SignInCustomer
      const currentMonthCustomers = await prisma.signInCustomer.findMany({
        where: {
          spending_artist: {
            equals: artistName,
            mode: "insensitive",
          },
          createdAt: {
            gte: startOfMonth,
            lte: endOfMonth,
          },
        },
      });

      let currentPiercing = 0;
      let currentJewelry = 0;
      let currentSaline = 0;
      let currentService = 0;

      for (const customer of currentMonthCustomers) {
        currentPiercing += customer.piercing_piercing || 0;
        currentJewelry += customer.piercing_jewlery || 0;
        currentSaline += customer.piercing_saline || 0;
        currentService += customer.piercing_service || 0;
      }

      // 2. Find highest peaks in recent 12 months from paystubs
      const paystubs = await prisma.paystub.findMany({
        where: {
          name: {
            equals: artistName,
            mode: "insensitive",
          },
          startDate: {
            gte: twelveMonthsAgoDate,
          },
        },
      });

      let peakPiercing = 0;
      let peakJewelry = 0;
      let peakSaline = 0;
      let peakService = 0;

      for (const stub of paystubs) {
        if (Number(stub.piercing_piercing || 0) > peakPiercing) {
          peakPiercing = Number(stub.piercing_piercing || 0);
        }
        if (Number(stub.piercing_jewlery || 0) > peakJewelry) {
          peakJewelry = Number(stub.piercing_jewlery || 0);
        }
        if (Number(stub.piercing_saline || 0) > peakSaline) {
          peakSaline = Number(stub.piercing_saline || 0);
        }
        if (Number(stub.piercing_service || 0) > peakService) {
          peakService = Number(stub.piercing_service || 0);
        }
      }

      // 3. Fetch Google Reviews
      const reviewsCount = await prisma.review.count({
        where: {
          comment: {
            contains: artistName,
            mode: "insensitive" as const,
          },
          createTime: {
            gte: startOfMonth,
            lte: endOfMonth,
          },
        },
      });

      const calcPercentage = (current: number, peak: number) => {
        if (peak <= 0) return current > 0 ? 100 : 0;
        return Number(((current / peak) * 100).toFixed(2));
      };

      const getRemaining = (current: number, peak: number) => {
        if (peak <= 0 || current >= peak) return "0.00";
        return (peak - current).toFixed(2);
      };

      const getBonus = (current: number, peak: number) => {
        if (peak <= 0) return current > 0 ? 200 : 0;
        return current > peak ? 200 : 0;
      };

      results.push({
        artistName,
        breakdown: {
          piercing: currentPiercing,
          service: currentService,
          jewelry: currentJewelry,
          saline: currentSaline,
        },
        kpiMetrics: {
          piercing: {
            current: currentPiercing,
            peak: peakPiercing,
            kpiPercentage: calcPercentage(currentPiercing, peakPiercing) + "%",
            amountNeededToReach: getRemaining(currentPiercing, peakPiercing),
            bonusEarned: getBonus(currentPiercing, peakPiercing),
          },
          service: {
            current: currentService,
            peak: peakService,
            kpiPercentage: calcPercentage(currentService, peakService) + "%",
            amountNeededToReach: getRemaining(currentService, peakService),
            bonusEarned: getBonus(currentService, peakService),
          },
          jewelry: {
            current: currentJewelry,
            peak: peakJewelry,
            kpiPercentage: calcPercentage(currentJewelry, peakJewelry) + "%",
            amountNeededToReach: getRemaining(currentJewelry, peakJewelry),
            bonusEarned: getBonus(currentJewelry, peakJewelry),
          },
          saline: {
            current: currentSaline,
            peak: peakSaline,
            kpiPercentage: calcPercentage(currentSaline, peakSaline) + "%",
            amountNeededToReach: getRemaining(currentSaline, peakSaline),
            bonusEarned: getBonus(currentSaline, peakSaline),
          },
          reviews: {
            count: reviewsCount,
            amount: reviewsCount * 3.0,
          },
        },
      });
    }

    return res.status(200).json({
      success: true,
      isOwner: currentUser.isOwner,
      period: {
        formatted: targetDate.format("MMMM YYYY"),
        start: targetDate.startOf("month").format("YYYY-MM-DD"),
        end: targetDate.endOf("month").format("YYYY-MM-DD"),
      },
      data: results,
    });
  } catch (error: any) {
    console.error("❌ Error in getKpiForPiercingArtist:", error);
    return res.status(500).json({ error: error.message });
  }
};

export const searchSignInCustomers = async (req: Request, res: Response) => {
  try {
    const { userId } = (req as any).user as { userId?: string };
    if (!userId) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const currentUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { isOwner: true },
    });

    if (!currentUser?.isOwner) {
      return res.status(403).json({ error: "You do not have permission" });
    }

    const { query, searchType } = req.body;
    if (!query || typeof query !== "string") {
      return res.status(400).json({ error: "Search query is required" });
    }
    if (searchType === "name" && !query.trim()) {
      return res.status(400).json({ error: "Search query is required" });
    }

    let cleanedQuery = query
      .toLowerCase()
      .trim()
      .replace(/[\+\(\)\-\s]/g, "");
    if (
      searchType === "phone" &&
      cleanedQuery.startsWith("1") &&
      cleanedQuery.length === 11
    ) {
      cleanedQuery = cleanedQuery.slice(1);
    }

    let whereCondition: any = {};

    if (searchType === "email") {
      whereCondition = {
        email: {
          contains: cleanedQuery,
          mode: "insensitive",
        },
      };
    } else if (searchType === "phone") {
      whereCondition = {
        phone: {
          contains: cleanedQuery,
          mode: "insensitive",
        },
      };
    } else if (searchType === "name") {
      whereCondition = {
        name: {
          contains: query.trim(),
          mode: "insensitive",
        },
      };
    } else {
      whereCondition = {
        OR: [
          { email: { contains: cleanedQuery, mode: "insensitive" } },
          { phone: { contains: cleanedQuery, mode: "insensitive" } },
          { name: { contains: cleanedQuery, mode: "insensitive" } },
        ],
      };
    }

    const matchedVisits = await prisma.signInCustomer.findMany({
      where: whereCondition,
      orderBy: { createdAt: "desc" },
      take: 100,
    });

    const groupedCustomers = new Map<string, any>();

    for (const visit of matchedVisits) {
      const rawPhone = visit.phone || "";
      let digitsOnly = rawPhone.replace(/\D/g, "");
      if (digitsOnly.length === 11 && digitsOnly.startsWith("1")) {
        digitsOnly = digitsOnly.slice(1);
      }

      const email = visit.email?.toLowerCase().trim() || "";
      const key = digitsOnly || email || visit.id;

      if (!key) continue;

      let customer = groupedCustomers.get(key);

      if (!customer) {
        customer = {
          id: visit.id,
          name: visit.name,
          email: visit.email,
          phone: visit.phone,
          dob: visit.dob,
          service: visit.service,
          visits: [],
          visitCount: 0,
          totalSpent: 0,
          latestVisit: null,
          signInCustomer: visit,
        };
        groupedCustomers.set(key, customer);
      }

      customer.visits.push(visit);
      customer.visitCount++;
      customer.totalSpent += visit.spending_amount || 0;

      if (
        !customer.latestVisit ||
        new Date(visit.createdAt) > new Date(customer.latestVisit.createdAt)
      ) {
        customer.latestVisit = visit;
        customer.signInCustomer = visit;
      }
    }

    const customers = Array.from(groupedCustomers.values())
      .map((customer) => {
        customer.visits.sort(
          (a: any, b: any) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        );
        const type_of_customer = getCustomerType(
          customer.visitCount,
          customer.latestVisit?.createdAt,
        );

        return {
          ...customer,
          type_of_customer,
          signInCustomer:
            customer.signInCustomer || customer.latestVisit || null,
        };
      })
      .sort(
        (a, b) =>
          new Date(b.latestVisit.createdAt).getTime() -
          new Date(a.latestVisit.createdAt).getTime(),
      );

    return res.json({
      success: true,
      data: customers,
    });
  } catch (error: any) {
    console.error("Search SignInCustomers error:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
};

export const generatePaystubForNormalPiercing = async (
  req: Request,
  res: Response,
) => {
  try {
    const { start_date, end_date, userId, artist_name } = req.body;

    if (!userId && !artist_name) {
      return res
        .status(400)
        .json({ error: "Either userId or artist_name is required" });
    }

    // 1. Fetch Employee configuration dynamically from database
    const employee = await prisma.user.findFirst({
      where: userId
        ? { id: userId }
        : { name: { equals: artist_name, mode: "insensitive" } },
    });

    if (!employee) {
      return res.status(404).json({ error: "Piercing artist not found" });
    }

    const artistName = employee.name;
    const hourlyRate = employee.wage ?? 13.5;
    const piercingCommRate = employee.commission_piercing ?? 0.1;
    const serviceCommRate = employee.commission_service ?? 0.1;
    const jewelryCommRate = employee.commission_jewelry ?? 0.2;
    const salineCommRate = employee.commission_saline ?? 0.1;
    const reviewBonusRate = employee.review_bonus_rate ?? 3.0;
    const targetPiercingServiceBonus =
      employee.kpi_piercing_service_bonus ?? 200.0;
    const targetJewelryBonus = employee.kpi_jewelry_bonus ?? 200.0;

    const fromDate = dayjs(start_date).toDate();
    const toDate = dayjs(end_date).toDate();

    const dailyLogs: any[] = [];
    let cursor = new Date(fromDate);

    // 2. Main Processing Loop
    while (cursor <= toDate) {
      const formatted = dayjs(cursor).format("MMDDYYYY");
      let dayServiceTotal = 0,
        dayPiercingTotal = 0,
        dayJewelry = 0,
        daySaline = 0,
        dayTips = 0,
        dayHours = 0,
        dayCash = 0,
        dayCashApp = 0,
        dayCard = 0,
        daySaleTax = 0;

      try {
        const [salesRes, promoRes] = await Promise.all([
          axios.post("https://hyperinkersform.com/api/fetching", {
            endDate: formatted,
          }),
          axios.post("https://hyperinkersform.com/api/fetching/promotion", {
            endDate: formatted,
          }),
        ]);

        const items = salesRes.data?.data || [];
        const promoData = promoRes.data?.data || {};

        const artistItems = items.filter(
          (i: any) =>
            i.artist?.toLowerCase() === artistName.toLowerCase() &&
            ["paid", "done"].includes(i.status?.toLowerCase()) &&
            (i.color ?? "piercing") === "piercing",
        );

        if (artistItems.length > 0) {
          const trackingIds = artistItems
            .map((i: any) => i.tracking_payment_id)
            .filter(Boolean);
          const payments = await prisma.trackingPayment.findMany({
            where: { id: { in: trackingIds } },
            select: { createdAt: true },
          });

          const sortedPayments = payments.sort(
            (a, b) =>
              dayjs(a.createdAt).valueOf() - dayjs(b.createdAt).valueOf(),
          );

          artistItems.forEach((i: any) => {
            const fullName = `${i?.firstName} ${i?.lastName}`;
            const price = Number(i?.price) || 0;
            const payment = getPiercingPaymentBreakdown(i);

            if (fullName.includes("*")) {
              dayServiceTotal += price;
            } else {
              dayPiercingTotal += price;
            }

            dayJewelry += Number(i?.priceJewelry) || 0;
            daySaline += Number(i?.priceSaline) || 0;
            dayTips += Number(i?.tip) || 0;
            dayCash += payment.cash;
            dayCashApp += payment.cashApp;
            dayCard += payment.card;
            daySaleTax += payment.saleTax;
          });

          const clockInStr =
            promoData[artistName]?._fullTimestamp ||
            promoData[artistName]?.fullTimestamp ||
            promoData[artistName];
          const lastPayment = sortedPayments[sortedPayments.length - 1];
          const clockOutTime = lastPayment?.createdAt;

          if (typeof clockInStr === "string" && clockOutTime) {
            const diffMinutes = dayjs(clockOutTime).diff(
              dayjs(clockInStr),
              "minute",
            );
            dayHours =
              diffMinutes > 0 ? Number((diffMinutes / 60).toFixed(2)) : 0.5;
          }
        }
        await delay(300);
      } catch (err) {
        console.error(`Fetch failed for ${formatted}:`, err);
      }

      const dLabor = dayHours * hourlyRate;
      const dComm =
        dayJewelry * jewelryCommRate +
        dayPiercingTotal * piercingCommRate +
        dayServiceTotal * serviceCommRate +
        daySaline * salineCommRate;

      dailyLogs.push({
        date: dayjs(cursor).format("MMM DD, YYYY"),
        hrs: dayHours,
        labor: dLabor,
        jewelry: dayJewelry,
        saline: daySaline,
        piercingPrice: dayPiercingTotal,
        servicePrice: dayServiceTotal,
        cash: dayCash,
        cashApp: dayCashApp,
        card: dayCard,
        saleTax: daySaleTax,
        tips: dayTips,
        commission: dComm,
        subtotal: dLabor + dComm + dayTips,
      });

      cursor.setDate(cursor.getDate() + 1);
    }

    // 3. Final Aggregations
    const totalHours = dailyLogs.reduce((acc, d) => acc + d.hrs, 0);
    const laborPay = totalHours * hourlyRate;
    const totalJ = dailyLogs.reduce((acc, d) => acc + d.jewelry, 0);
    const totalS = dailyLogs.reduce((acc, d) => acc + d.saline, 0);
    const totalPiercing = dailyLogs.reduce(
      (acc, d) => acc + d.piercingPrice,
      0,
    );
    const totalService = dailyLogs.reduce((acc, d) => acc + d.servicePrice, 0);
    const totalTips = dailyLogs.reduce((acc, d) => acc + d.tips, 0);
    const totalCash = dailyLogs.reduce((acc, d) => acc + d.cash, 0);
    const totalCashApp = dailyLogs.reduce((acc, d) => acc + d.cashApp, 0);
    const totalCard = dailyLogs.reduce((acc, d) => acc + d.card, 0);
    const totalSaleTax = Number(
      dailyLogs.reduce((acc, d) => acc + d.saleTax, 0).toFixed(2),
    );
    const totalCollected = totalCash + totalCashApp + totalCard;
    const totalSales = totalPiercing + totalService + totalJ + totalS;

    const piercingComm = totalPiercing * piercingCommRate;
    const jewelryComm = totalJ * jewelryCommRate;
    const serviceComm = totalService * serviceCommRate;
    const salineComm = totalS * salineCommRate;
    const totalCommission =
      piercingComm + jewelryComm + serviceComm + salineComm;

    // 4. Fetch 5-Star Reviews
    const baseReviewFilter = {
      comment: {
        contains: artistName,
        mode: "insensitive" as const,
      },
    };

    const totalFiveStarReviews = await prisma.review.count({
      where: {
        ...baseReviewFilter,
        createTime: { gte: fromDate, lte: toDate },
      },
    });

    // 5. KPI Peak Analysis & Bonus Calculation
    const twelveMonthsAgo = dayjs(fromDate).subtract(12, "month").toDate();
    const pastPaystubs = await prisma.paystub.findMany({
      where: {
        name: { equals: artistName, mode: "insensitive" },
        createdAt: { gte: twelveMonthsAgo },
        startDate: { lt: fromDate },
      },
    });

    const currentPiercingServiceTotal = totalPiercing + totalService;
    const maxPastPiercingService = pastPaystubs.reduce((max, stub) => {
      const stubPiercing = stub.piercing_piercing || 0;
      const stubService = stub.piercing_service || 0;
      return Math.max(max, stubPiercing + stubService);
    }, 0);

    let piercingServiceBonus = 0;
    let piercingServiceKpiPercentage = 100;
    let piercingServiceRemaining = 0;

    if (maxPastPiercingService > 0) {
      piercingServiceKpiPercentage =
        (currentPiercingServiceTotal / maxPastPiercingService) * 100;
      if (currentPiercingServiceTotal > maxPastPiercingService) {
        piercingServiceBonus = targetPiercingServiceBonus;
      } else {
        piercingServiceRemaining =
          maxPastPiercingService - currentPiercingServiceTotal;
      }
    } else {
      piercingServiceBonus =
        currentPiercingServiceTotal > 0 ? targetPiercingServiceBonus : 0;
    }

    const maxPastJewelry = pastPaystubs.reduce((max, stub) => {
      return Math.max(max, stub.piercing_jewlery || 0);
    }, 0);

    let jewelryBonus = 0;
    let jewelryKpiPercentage = 100;
    let jewelryRemaining = 0;

    if (maxPastJewelry > 0) {
      jewelryKpiPercentage = (totalJ / maxPastJewelry) * 100;
      if (totalJ > maxPastJewelry) {
        jewelryBonus = targetJewelryBonus;
      } else {
        jewelryRemaining = maxPastJewelry - totalJ;
      }
    } else {
      jewelryBonus = totalJ > 0 ? targetJewelryBonus : 0;
    }

    const reviewBonus = totalFiveStarReviews * reviewBonusRate;

    const netPay =
      laborPay +
      totalCommission +
      totalTips +
      piercingServiceBonus +
      jewelryBonus +
      reviewBonus;
    const totalWorkDays = dailyLogs.filter((d) => d.subtotal > 0).length;

    return res.json({
      success: true,
      artist: {
        id: employee.id,
        name: artistName,
        hourlyRate,
        commRates: {
          piercing: piercingCommRate * 100,
          service: serviceCommRate * 100,
          jewelry: jewelryCommRate * 100,
          saline: salineCommRate * 100,
        },
      },
      period: {
        formatted: `${dayjs(fromDate).format("MMM DD")} - ${dayjs(toDate).format("MMM DD, YYYY")}`,
      },
      stats: {
        totalHours: totalHours.toFixed(2),
        laborPay,
        totalCommission,
        breakdown: { piercingComm, jewelryComm, serviceComm, salineComm },
        totalTips,
        paymentReconciliation: {
          cash: totalCash,
          cashApp: totalCashApp,
          card: totalCard,
          saleTax: totalSaleTax,
          collected: totalCollected,
          sales: totalSales,
          salesBreakdown: {
            piercing: totalPiercing,
            replaceBuy: totalService,
            jewelry: totalJ,
            saline: totalS,
          },
          difference: Number(
            (totalCollected - totalSaleTax - totalSales).toFixed(2),
          ),
        },
        kpiMetrics: {
          piercingService: {
            current: currentPiercingServiceTotal,
            peak: maxPastPiercingService,
            kpiPercentage: piercingServiceKpiPercentage.toFixed(1) + "%",
            amountNeededToReach:
              piercingServiceRemaining > 0
                ? piercingServiceRemaining.toFixed(2)
                : "0.00",
            bonusEarned: piercingServiceBonus,
          },
          jewelry: {
            current: totalJ,
            peak: maxPastJewelry,
            kpiPercentage: jewelryKpiPercentage.toFixed(1) + "%",
            amountNeededToReach:
              jewelryRemaining > 0 ? jewelryRemaining.toFixed(2) : "0.00",
            bonusEarned: jewelryBonus,
          },
          reviews: { count: totalFiveStarReviews, amount: reviewBonus },
        },
        netPay,
        totalWorkDays,
      },
      dailyLogs: dailyLogs.filter(
        (d) =>
          d.subtotal > 0 || d.cash > 0 || d.cashApp > 0 || d.card > 0,
      ),
    });
  } catch (error: any) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
};
