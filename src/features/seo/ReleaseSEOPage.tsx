import { useParams } from 'react-router-dom';
import { TrackSEOPage } from './TrackSEOPage';

/** Releases are single tracks today, so a release link opens that track rather than a page of its own. */
export const ReleaseSEOPage = () => <TrackSEOPage key={useParams().slug} />;
