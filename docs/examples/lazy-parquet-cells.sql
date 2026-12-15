-- Run against the bundled Hacker News Demo. The first photo stays inline.
-- Click a larger image, the notes or the binary download to read its value.
SELECT
    id,
    CASE WHEN id = 1 THEN photo ELSE photo || from_hex(repeat('00', 70000)) END AS picture,
    concat('# Sample ', id, chr(10), repeat('Example text. ', 6000)) AS notes,
    from_hex(repeat('00FF42', 100000)) AS payload
FROM (SELECT row_number() OVER () AS id, photo FROM multimodal_samples)
ORDER BY id;
