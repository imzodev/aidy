import { Hero } from '../components/sections/Hero';
import { Showcase } from '../components/sections/Showcase';
import { Bento } from '../components/sections/Bento';
import { Privacy } from '../components/sections/Privacy';
import { Install } from '../components/sections/Install';

export default function Home() {
  return (
    <>
      <Hero />
      <Showcase />
      <Bento />
      <Privacy />
      <Install />
    </>
  );
}
