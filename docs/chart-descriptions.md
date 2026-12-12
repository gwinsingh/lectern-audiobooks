# Writing spoken chart descriptions for Lectern

This is the brief for whoever writes the descriptions: a person, or an AI model that can look at images. Lectern is a
private audiobook player (books the user owns, narrated locally, read-along text). Trading books are full of charts. While the narration discusses a chart, the player shows it, and a "Describe" button (and optionally an
automatic step) plays a short **spoken description** of the chart, narrated by the same voice as the book. While each
sentence of your description is spoken, the chart viewer zooms to the area that sentence talks about.

The rule that matters most: a description must be based on the **topic that is
ongoing** in the passage. Not "this shows Apple from 2002 to 2014", but "this shows Apple from 2002 to 2014, in an
uptrend from about 10 to 200 dollars" and then whatever matters for the lesson: if the passage is about trends, point
out the higher highs and higher lows; if it is about ranges, the price band (support and resistance levels); if it is
about a base or a breakout, the base's length and depth, the pivot price, and what volume did; if it is about selling,
where the warning signs or the break came; for earnings tables, the numbers that make the point.

## For each packet in your list
1. Read the packet (a text file). It gives: the book, chapter, the headings above the figure, the label/caption, the
   image path, and the passage around the figure (the discussion is between [[ and ]]; the line
   ">>>>>> THE FIGURE APPEARS HERE IN THE BOOK <<<<<<" marks where the picture sits).
2. Look at the image (the packet gives the IMAGE FILE path). Read the axes, dates, prices, annotations,
   moving averages, volume bars, labels the author drew on it.
3. Decide the topic: what is the passage teaching at this point? (one short phrase, e.g. "cup-with-handle base and
   pivot", "stage 2 advance above the 30-week MA", "volume dry-up before breakout", "stage 3 top and the sell signal").
4. Write the description and the look-points, and save them to the packet's OUTPUT FILE as JSON (create the folder if
   it does not exist), UTF-8:

```json
{"kind": "chart", "topic": "cup-with-handle base and pivot",
 "desc": ["Daily chart of Netflix, January to June 2009, with volume below.",
          "The stock spends about seven weeks in a base between roughly 30 and 37 dollars, the pullbacks getting smaller from left to right.",
          "It breaks out above the pivot near 37 in late March on volume about twice the average, then pulls back to the breakout point and rebounds within five days.",
          "That quick snap back to new highs is the tennis ball action the author describes."],
 "look": [{"s": 1, "label": "Base, 30 to 37 dollars", "box": [0.18, 0.30, 0.62, 0.70]},
          {"s": 2, "label": "Breakout on volume", "box": [0.58, 0.15, 0.80, 0.95]}],
 "by": "claude", "made": "2026-11-30"}
```

## Rules for `desc` (it is read aloud, so write for the ear)
- 2 to 5 sentences, about 35 to 110 words in all. First sentence: what the chart is (company or index, ticker if
  given, daily/weekly, the period shown). Then what matters for the topic, with concrete approximate values read off
  the chart ("about 45 dollars", "roughly 30 percent deep", "about seven weeks"). Last sentence may tie it to the lesson.
- Only what you can see in the image or read in the passage. Say "about"/"roughly" for values read from axes. If the
  axis is unreadable, describe the shape without numbers. Never guess a ticker, a date or a price you cannot see/read.
- Complement the narration; do not repeat the passage sentence by sentence.
- Plain spoken English. No markdown, no bullet symbols, no "as you can see in the image", no "the figure shows" every
  time (vary it). Write numbers as digits ("37 dollars", "50 percent", "the 50-day moving average"); write dates as
  words ("late March 2009"), not 3/27/09. Spell out abbreviations the first time if they would sound odd (say
  "moving average" rather than "MA" when it is not obvious).
- Tables: what the table compares and the one or two numbers that make the author's point. Diagrams: what the diagram
  explains, in order. Photos or decorative pictures (author photo, cover, logo): kind "photo"/"other" and one short
  sentence, no look-points.

## Rules for `look`
- Zero to four entries. `s` = index (0-based) of the desc sentence it belongs to. `label` = 2 to 6 words shown on the
  screen. `box` = [x0, y0, x1, y1] as fractions of the image's width and height (0,0 = top left; 1,1 = bottom right),
  around the area that sentence talks about. Rough is fine; make it generous rather than tight. Leave out a sentence
  that is about the whole chart.

## Other
- `kind`: chart | table | diagram | screenshot | photo | other.
- The book text and images are private copies: do not post them anywhere or quote them outside the description files.
- Work through every packet in your list. If an image cannot be read, still write a JSON with kind "other" and a one-
  sentence desc from the caption/passage, and note it in your report.
- At the end, validate every JSON you wrote with a short Python check (parses; keys kind/topic/desc/look/by/made; desc
  is a list of 1 to 6 strings; every box has 4 numbers between 0 and 1 with x0<x1, y0<y1; every s < len(desc)).
- Report: how many written, any problems, and 3 example descriptions you think are the best.
