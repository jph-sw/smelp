import { queryOptions } from "@tanstack/react-query";
import { orpc } from "../orpc";

export const calendarFeedQueryOptions = queryOptions({
	queryKey: ["calendar-feed"],
	queryFn: () => orpc.calendarFeed.find(),
});

export const createCalendarFeed = () => orpc.calendarFeed.create();

export const removeCalendarFeed = () => orpc.calendarFeed.remove();
