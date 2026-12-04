import {buildSnapshot} from './catalog.mjs';

const list = (year, title, author, fields = {}) => ({
  year, title, author, series: '', picked_by: '', date_read: '', goodreads_link: '', best_of: '', worst_of: '', ...fields,
});
const stats = (year, title, fields = {}) => ({
  year, title, year_published: '', genre: '', pages: '', summary: '', general_thoughts: '', ...fields,
});
const ratings = (year, title, fields = {}) => ({
  year, title, 'reader.Alex': '', 'reader.Jordan': '', 'reader.Riley': '', 'Average Rating': '',
  'Autumn (has read)': true, ...fields,
});
export function fixtureInputs() {
  return {
    list: [
      list(2023, 'The Lantern Road', 'Talia Fern', {date_read: '2/15', picked_by: 'Alex'}),
      list(2025, 'The Lantern Road', 'Talia Fern', {picked_by: 'Jordan'}),
      list(2024, 'A Compass of Rain', 'Nora Vale', {series: 'Weather Archive, Book 1'}),
      list('Currently Reading', 'The Glass Orchard', 'Nora Vale', {series: 'Weather Archive, Book 2'}),
      list('Upcoming', 'The Briar Atlas', 'Kit Stone'),
      list('Upcoming', 'An Empty Station', 'Lin Ember'),
      list(2022, 'A Distant Harbor', 'Avery Quinn'),
    ],
    stats: [
      stats('Upcoming', 'The Briar Atlas'),
      stats('0', 'The Glass Orchard', {
        genre: 'Fantasy|Mystery', summary: 'A mapmaker travels to an orchard of glass to investigate a vanished village. At the end, the orchard keeper is revealed to be the moon.',
      }),
      stats(2025, '  THE Lantern  Road  ', {genre: 'Fantasy|Adventure', summary: 'A traveler follows strange lamps.'}),
      stats(2024, 'A Compass of Rain', {genre: 'Fantasy', summary: 'A storm archivist seeks a missing compass.'}),
      stats(2023, 'The Lantern Road', {pages: 250, genre: 'Fantasy|Adventure', summary: 'A courier follows lamps through the hills.'}),
      stats('Upcoming', 'An Empty Station'),
    ],
    ratings: [
      ratings(2024, 'A Compass of Rain', {'reader.Alex': 4, 'reader.Jordan': 4, 'Average Rating': 4}),
      ratings(2025, 'The Lantern Road', {'reader.Alex': 5, 'reader.Jordan': 2, 'reader.Riley': 1, 'Average Rating': 2.666667}),
      ratings(2023, 'The Lantern Road', {'reader.Alex': 4, 'reader.Jordan': '0', 'reader.Riley': '', 'Average Rating': 2})
    ],
  };
}
export const fixtureSnapshot = (date = new Date()) => buildSnapshot(fixtureInputs(), date);
